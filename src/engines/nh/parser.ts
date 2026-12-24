import type * as cheerio from 'cheerio'
import { DateTime } from 'luxon'

import { Award } from '../../core/Award.js'
import { Flight } from '../../core/Flight.js'
import { Parser, ParserError } from '../../core/Parser.js'
import { normalizeAvailabilityStatus } from '../../core/parserUtils.js'
import type { Results } from '../../core/Results.js'
import { Segment } from '../../core/Segment.js'
import { closestYear, validAirportCode, validDate } from '../../core/utils.js'
import { getAircraft, getAllAirports } from '../../data/store.js'
import type { Cabin, PricingBasis } from '../../types.js'

const RE_DATE = /^[A-Za-z]{3}\s\d+/
const RE_TIME = /\d{2}:\d{2}/
const RE_AIRCRAFT = /^[A-Z0-9]{3,4}\b/
const RE_LAG_DAYS = /([+-]\d+)(?:\s*days?)?/i
const RE_PAREN_IATA = /\(([A-Z0-9]{3})\)\s*$/
const RE_FLIGHT_NUM = /\b([A-Z0-9]{2}\d{1,4})\b/
const RE_TERMINAL = /\s*Terminal:\s*[A-Za-z0-9-]+/gi
const RE_AWARD_FAMILY = /icon_award_family_(\d+)/i
const RE_MILEAGE = /Required mileage\s+([\d,]+)\s+Miles/i
const RE_FEES = /Taxes\/Fees\/Charges\/Airline Charges\s+([A-Z]{3})\s+([\d,]+(?:\.\d+)?)/i
const RE_PAX_COUNT = /For\s+(\d+)\s+passenger/i

const CABIN_NAMES: Record<string, Cabin> = {
  'economy class': 'economy',
  economy: 'economy',
  'premium economy': 'premium',
  'business class': 'business',
  business: 'business',
  'first class': 'first',
  first: 'first'
}

const BOARDING_CLASS_TO_CABIN: Record<string, Cabin> = {
  CFF1: 'economy',
  CFF4: 'premium',
  CFF2: 'business',
  CFF3: 'first'
}

const AWARD_RADIO_TO_FAMILY: Record<string, string> = {
  '1400': '01',
  '1200': '02'
}

const ANA_CITY_DISPLAY_MAP: Record<string, string> = {
  'hong kong': 'HKG',
  'tokyo (haneda)': 'HND',
  'tokyo / haneda': 'HND',
  haneda: 'HND',
  'tokyo (narita)': 'NRT',
  'tokyo / narita': 'NRT',
  narita: 'NRT',
  'tokyo (all)': 'TYO',
  tokyo: 'TYO',
  'osaka (kansai)': 'KIX',
  'osaka / kansai': 'KIX',
  kansai: 'KIX',
  'taipei (taoyuan)': 'TPE',
  taoyuan: 'TPE',
  'taipei (songshan)': 'TSA',
  songshan: 'TSA',
  taipei: 'TPE',
  'san francisco': 'SFO',
  'san francisco (sfo)': 'SFO',
  'los angeles': 'LAX',
  'los angeles (lax)': 'LAX',
  denver: 'DEN',
  chicago: 'ORD',
  "chicago (o'hare)": 'ORD',
  singapore: 'SIN',
  bangkok: 'BKK',
  'bangkok (bkk)': 'BKK',
  'kuala lumpur': 'KUL',
  jakarta: 'CGK',
  hanoi: 'HAN',
  'ho chi minh city': 'SGN',
  manila: 'MNL',
  'seoul (incheon)': 'ICN',
  'seoul (gimpo)': 'GMP',
  'sapporo (chitose)': 'CTS',
  'new york (jfk)': 'JFK',
  'london (heathrow)': 'LHR'
}

interface NhAwardPricingEntry {
  mileageCost: number | null
  fees: string | null
  pricingBasis: PricingBasis | null
}

type NhAwardPricingSidecar = Record<string, NhAwardPricingEntry>

interface NhAirportsSidecar {
  airports?: Array<{ name: string; codeSuggest: string }>
}

interface NhJsonSegment {
  airline?: string
  flight: string
  aircraft?: string | null
  fromCity: string
  toCity: string
  date: string
  departure: string
  arrival: string
  lagDays?: number
  stops?: number
  cabin?: Cabin | null
}

interface NhJsonOffer {
  cabin: Cabin
  cabins?: Cabin[]
  status: unknown
  seatsAvailable?: number | null
  exact?: boolean
  mileageCost?: number | null
  fees?: string | null
  pricingBasis?: PricingBasis | null
}

interface NhJsonFlight {
  segments: NhJsonSegment[]
  offers?: NhJsonOffer[]
}

interface NhJsonPayload {
  error?: string
  errors?: Array<{ message?: string }>
  status?: string
  bounds?: Array<{ flights?: NhJsonFlight[] }>
  flights?: NhJsonFlight[]
}

export class NHParser extends Parser {
  parse(results: Results): Array<Flight | Award> {
    const airportMap = this.loadAirports(results)
    const awardPricingSidecar =
      (results.contents('json', 'awardPricing') as NhAwardPricingSidecar | null) ?? null

    const hasOutbound = results.assets.html.some((a) => a.name === 'outbound')
    const hasInbound = results.assets.html.some((a) => a.name === 'inbound')

    if (hasOutbound || hasInbound) {
      const outFlights = hasOutbound
        ? this.parseHtml(results.$('outbound'), true, airportMap, awardPricingSidecar)
        : []
      const inFlights = hasInbound
        ? this.parseHtml(results.$('inbound'), false, airportMap, awardPricingSidecar)
        : []
      return [...outFlights, ...inFlights]
    }

    if (results.assets.html.length > 0) {
      const firstHtmlName = results.assets.html.some((a) => a.name === 'results')
        ? 'results'
        : results.assets.html[0].name
      return this.parseHtml(results.$(firstHtmlName), true, airportMap, awardPricingSidecar)
    }

    const jsonAsset =
      results.assets.json.find((a) => a.name === 'results') ??
      results.assets.json.find((a) => a.name !== 'airports' && a.name !== 'awardPricing')
    if (jsonAsset) {
      const rawJson = results.contents('json', jsonAsset.name)
      return this.parseJson(rawJson, airportMap)
    }

    throw new ParserError('Missing NH HTML or JSON results asset')
  }

  private loadAirports(results: Results): Map<string, string> {
    const map = new Map<string, string>()

    for (const [key, code] of Object.entries(ANA_CITY_DISPLAY_MAP)) {
      map.set(key, code)
    }
    for (const [iata, info] of Object.entries(getAllAirports())) {
      map.set(info.name.toLowerCase(), iata)
    }

    const sidecar = results.contents('json', 'airports') as NhAirportsSidecar | null
    if (sidecar && Array.isArray(sidecar.airports)) {
      const reMeta = /^(.+)(\(.+\))$/
      const meta = new Map<string, Array<{ name: string; codeSuggest: string }>>()
      for (const airport of sidecar.airports) {
        if (!airport.name || !airport.codeSuggest) continue
        map.set(airport.name.trim().toLowerCase(), airport.codeSuggest.trim().toUpperCase())
        const m = reMeta.exec(airport.name)
        if (m) {
          const base = m[1].trim()
          const arr = meta.get(base) ?? []
          arr.push(airport)
          meta.set(base, arr)
        }
      }
      for (const [base, list] of meta) {
        if (list.length === 1 && /\(All\)$/i.test(list[0].name)) {
          map.set(base.toLowerCase(), list[0].codeSuggest.trim().toUpperCase())
        }
      }
    }

    return map
  }

  private resolveAirportCode(raw: string, airportMap: Map<string, string>): string {
    const trimmed = raw.replace(RE_TERMINAL, '').trim()
    const upper = trimmed.toUpperCase()
    if (validAirportCode(upper)) {
      return upper
    }
    const parenMatch = RE_PAREN_IATA.exec(upper)
    if (parenMatch && validAirportCode(parenMatch[1])) {
      return parenMatch[1]
    }
    const mapped = airportMap.get(trimmed.toLowerCase())
    if (mapped && validAirportCode(mapped)) {
      return mapped
    }
    throw new ParserError(`Unrecognized NH airport: "${raw}"`)
  }

  private resolveAircraft(raw: string | null | undefined): string | null {
    if (!raw) return null
    const m = RE_AIRCRAFT.exec(raw.trim().toUpperCase())
    const token = m ? m[0] : raw.trim().toUpperCase()
    const info = getAircraft(token)
    return info?.icao ?? token
  }

  private parseHtml(
    $: cheerio.CheerioAPI | null,
    isOutbound: boolean,
    airportMap: Map<string, string>,
    awardPricingSidecar: NhAwardPricingSidecar | null
  ): Flight[] {
    if (!$) return []

    const cards = $('div.itinModeAvailabilityResult')
    const hasCards = cards.length > 0
    const hasAwardRadios = $('input[name="selectAward"]').length > 0
    const fareCols = $('tr.fareGroup').find('th')

    if (!hasCards && fareCols.length === 0) {
      const bodyText = $('body').text().trim().toLowerCase()
      const titleText = $('title').text().trim().toLowerCase()
      const combined = `${titleText} ${bodyText}`

      if (
        !hasAwardRadios &&
        (titleText.includes('image authentication') ||
          bodyText.includes('image authentication in order to prevent fraudulent manipulation') ||
          $('iframe[title*="reCAPTCHA" i], .g-recaptcha').length > 0)
      ) {
        throw new ParserError('NH response returned CAPTCHA / Image authentication page')
      }
      if (
        combined.includes('temporarily unavailable') ||
        combined.includes('access denied') ||
        combined.includes('system error') ||
        combined.includes('service error')
      ) {
        throw new ParserError('NH response returned service error or access block page')
      }
      if (
        combined.includes('sign in') ||
        combined.includes('amc number') ||
        combined.includes('login')
      ) {
        throw new ParserError('NH response returned login page instead of availability')
      }
      if (
        $('.noFlight, #noFlightResult, #E_A01P01_0006, .E_A01P01_0006').length > 0 ||
        combined.includes('e_a01p01_0006') ||
        combined.includes('w_a01p02_0003') ||
        combined.includes('there are no results that match your specified search criteria') ||
        $('#conditionInput, form[name="conditionInput"]').length > 0 ||
        titleText.includes('search criteria')
      ) {
        return []
      }
      throw new ParserError('Unexpected NH HTML page structure: missing fareGroup table')
    }

    if (hasCards) {
      return this.parseReiCardsHtml($, isOutbound, airportMap, awardPricingSidecar)
    }

    const columns: Cabin[] = []
    for (let i = 0; i < fareCols.length; i++) {
      const text = $(fareCols.get(i)).text().trim().toLowerCase()
      const cabin = CABIN_NAMES[text]
      if (!cabin) {
        throw new ParserError(`Unrecognized NH cabin column: "${text}"`)
      }
      columns.push(cabin)
    }

    const rows = $('tr.oneWayDisplayPlan')
    if (rows.length === 0) {
      return []
    }

    const referenceDate = isOutbound ? this.query.departDate : this.query.returnDate
    if (!referenceDate) {
      throw new ParserError('Missing referenceDate for NH inbound HTML parse')
    }

    const flights: Flight[] = []

    rows.each((_, row) => {
      const availability = this.parseHtmlAvailability($, row, columns)
      if (availability.size === 0) {
        return
      }

      const segments: Segment[] = []
      let currentDate = referenceDate

      $(row)
        .find('div.designTr')
        .each((__, segEl) => {
          const sections = $(segEl).children('div.designTr')
          if (sections.length === 0) {
            return
          }

          const dateChange = $(segEl).find('div.optionalRow.dateChange')
          if (dateChange.length > 0) {
            currentDate = this.parseAnaDate($(dateChange.get(0)).text().trim(), referenceDate)
          }

          const dep = this.parseTimeAndCity($, sections.get(0), airportMap)
          const arr = this.parseTimeAndCity($, sections.get(1), airportMap)
          const info = this.parseFlightInfo($, sections.get(2))

          segments.push(
            new Segment({
              ...info,
              fromCity: dep.city,
              toCity: arr.city,
              date: currentDate,
              departure: dep.time,
              arrival: arr.time,
              lagDays: arr.lagDays
            })
          )
        })

      if (segments.length === 0) {
        throw new ParserError('Unable to parse NH flight segments')
      }

      const partner = this.isPartner(segments)
      const awards: Award[] = []

      for (const [cabin, waitlisted] of availability) {
        const fare = this.findFare(cabin)
        if (!fare) {
          throw new ParserError(`Missing NH fare definition for cabin ${cabin}`)
        }
        awards.push(
          new Award(
            {
              engine: this.id,
              partner,
              cabins: Array(segments.length).fill(cabin),
              fare,
              quantity: this.query.quantity,
              requestedPassengers: this.query.quantity,
              exact: false,
              waitlisted,
              mileageCost: null,
              fees: null,
              pricingBasis: null
            },
            null,
            this.config
          )
        )
      }

      flights.push(new Flight(segments, awards))
    })

    return flights
  }

  private parseReiCardsHtml(
    $: cheerio.CheerioAPI,
    isOutbound: boolean,
    airportMap: Map<string, string>,
    awardPricingSidecar: NhAwardPricingSidecar | null
  ): Flight[] {
    const referenceDate = isOutbound ? this.query.departDate : this.query.returnDate
    if (!referenceDate) {
      throw new ParserError('Missing referenceDate for NH HTML parse')
    }

    const activeFamily = this.detectActiveAwardFamily($)
    const footerPricing = this.parseFooterPricing($)
    const pageCabin: Cabin = this.detectPageCabin($) ?? this.query.cabin ?? 'economy'

    const inboundContainer = $('div.selectItineraryInbound')
    const outboundContainer = $('div.selectItineraryOutbound')
    let containerDate = referenceDate
    let cards: ReturnType<cheerio.CheerioAPI>

    if (isOutbound && outboundContainer.length > 0) {
      const dateLabel = outboundContainer.find('.itineraryDate em').first().text().trim()
      if (dateLabel) containerDate = this.parseAnaDate(dateLabel, referenceDate)
      cards = outboundContainer.find('div.itinModeAvailabilityResult')
    } else if (!isOutbound && inboundContainer.length > 0) {
      const dateLabel = inboundContainer.find('.itineraryDate em').first().text().trim()
      if (dateLabel) containerDate = this.parseAnaDate(dateLabel, referenceDate)
      cards = inboundContainer.find('div.itinModeAvailabilityResult')
    } else {
      const dateLabel = $('.itineraryDate em').first().text().trim()
      if (dateLabel) containerDate = this.parseAnaDate(dateLabel, referenceDate)
      cards = $('div.itinModeAvailabilityResult')
    }

    const flights: Flight[] = []

    cards.each((_, card) => {
      const waitlisted = $(card).find('.flagWait').length > 0
      const awardFamily = this.detectCardAwardFamily($, card) ?? activeFamily
      const pricing: NhAwardPricingEntry =
        (awardFamily && awardPricingSidecar?.[awardFamily]) ||
        (!awardFamily || !activeFamily || awardFamily === activeFamily
          ? footerPricing
          : { mileageCost: null, fees: null, pricingBasis: null })

      const segEls = $(card).find('.flightSchedule')
      if (segEls.length === 0) {
        throw new ParserError('Unable to parse NH 2026 card flight segments')
      }

      const segments: Segment[] = []
      const segCabins: Cabin[] = []
      let currentDate = containerDate
      let prevArrTime: string | null = null
      let prevLagDays = 0

      segEls.each((idx, segEl) => {
        const dateChange = $(segEl).find('.dateChange, .optionalRow.dateChange').first().text().trim()
        if (dateChange) {
          currentDate = this.parseAnaDate(dateChange, referenceDate)
        } else if (idx > 0 && prevLagDays > 0) {
          currentDate =
            DateTime.fromISO(currentDate, { zone: 'utc' }).plus({ days: prevLagDays }).toISODate() ??
            currentDate
        }

        const depCityRaw = $(segEl)
          .find('.airportDeparture')
          .first()
          .clone()
          .find('.terminalInfoDeparture')
          .remove()
          .end()
          .text()
          .trim()
        const depTimeRaw = $(segEl).find('.timeDeparture').first().text().trim()
        const depTimeMatch = RE_TIME.exec(depTimeRaw)
        if (!depTimeMatch) {
          throw new ParserError(`Failed to parse NH departure time: "${depTimeRaw}"`)
        }
        const depTime = depTimeMatch[0]

        if (!dateChange && idx > 0 && prevLagDays === 0 && prevArrTime && depTime < prevArrTime) {
          currentDate =
            DateTime.fromISO(currentDate, { zone: 'utc' }).plus({ days: 1 }).toISODate() ??
            currentDate
        }

        const arrAirportEl = $(segEl).find('.airportArrival').first()
        const arrCitySpan = arrAirportEl.children('span').first()
        const arrCityRaw = (
          arrCitySpan.length > 0
            ? arrCitySpan.text()
            : arrAirportEl.clone().find('.terminalInfoArrival').remove().end().text()
        ).trim()

        const arrTimeEl = $(segEl).find('.timeArrival').first()
        const arrTimeRaw = arrTimeEl.text().trim()
        const arrTimeMatch = RE_TIME.exec(arrTimeRaw)
        if (!arrTimeMatch) {
          throw new ParserError(`Failed to parse NH arrival time: "${arrTimeRaw}"`)
        }
        const arrTime = arrTimeMatch[0]
        const lagText = arrTimeEl.find('span').first().text().trim() || arrTimeRaw.slice(arrTime.length)
        const lagMatch = RE_LAG_DAYS.exec(lagText)
        const lagDays = lagMatch ? Number.parseInt(lagMatch[1], 10) : 0

        const detailEl = $(segEl).find('.detailInformation').first()
        const detailText = detailEl.text().replace(/\s+/g, ' ').trim()
        const flightMatch = RE_FLIGHT_NUM.exec(detailText.toUpperCase())
        if (!flightMatch) {
          throw new ParserError(`Failed to parse NH flight number from: "${detailText}"`)
        }
        const flight = flightMatch[1]

        const aircraftToken =
          detailEl
            .find('a, span')
            .toArray()
            .map((el) => $(el).text().trim().toUpperCase())
            .find((t) => RE_AIRCRAFT.test(t) && t !== flight) ??
          detailText
            .slice(flightMatch.index + flight.length)
            .trim()
            .split(/\s+/)[0]

        const segCabin = this.extractCabinFromText(detailText) ?? pageCabin
        segCabins.push(segCabin)

        segments.push(
          new Segment({
            airline: flight.slice(0, 2),
            flight,
            aircraft: this.resolveAircraft(aircraftToken),
            fromCity: this.resolveAirportCode(depCityRaw, airportMap),
            toCity: this.resolveAirportCode(arrCityRaw, airportMap),
            date: currentDate,
            departure: depTime,
            arrival: arrTime,
            lagDays
          })
        )

        prevArrTime = arrTime
        prevLagDays = lagDays
      })

      const mainCabin = segCabins[0] ?? pageCabin
      const fare = this.findFare(mainCabin)
      if (!fare) {
        throw new ParserError(`Missing NH fare definition for cabin ${mainCabin}`)
      }

      const award = new Award(
        {
          engine: this.id,
          partner: this.isPartner(segments),
          cabins: segCabins,
          fare,
          quantity: this.query.quantity,
          requestedPassengers: this.query.quantity,
          exact: false,
          waitlisted,
          mileageCost: pricing.mileageCost,
          fees: pricing.fees,
          pricingBasis: pricing.pricingBasis
        },
        null,
        this.config
      )

      flights.push(new Flight(segments, [award]))
    })

    return flights
  }

  private detectActiveAwardFamily($: cheerio.CheerioAPI): string | null {
    const checked = $('input[name="selectAward"]:checked').first()
    if (checked.length === 0) return null
    const val = (checked.attr('value') ?? '').trim()
    return AWARD_RADIO_TO_FAMILY[val] ?? null
  }

  private detectCardAwardFamily(
    $: cheerio.CheerioAPI,
    card: Parameters<cheerio.CheerioAPI>[0]
  ): string | null {
    const src = $(card).find('img[src*="icon_award_family_"]').first().attr('src') ?? ''
    const m = RE_AWARD_FAMILY.exec(src)
    return m ? m[1] : null
  }

  private detectPageCabin($: cheerio.CheerioAPI): Cabin | null {
    const selected = $('select[name="boardingClass"] option:selected').first().attr('value')
    if (selected && BOARDING_CLASS_TO_CABIN[selected]) {
      return BOARDING_CLASS_TO_CABIN[selected]
    }
    return null
  }

  private extractCabinFromText(text: string): Cabin | null {
    const lower = text.toLowerCase()
    for (const [label, cabin] of Object.entries(CABIN_NAMES)) {
      if (lower.includes(label)) {
        return cabin
      }
    }
    return null
  }

  private parseFooterPricing($: cheerio.CheerioAPI): NhAwardPricingEntry {
    const bodyText = $('body').text().replace(/\s+/g, ' ')
    const milesMatch = RE_MILEAGE.exec(bodyText)
    const feesMatch = RE_FEES.exec(bodyText)
    const paxMatch = RE_PAX_COUNT.exec(bodyText)
    const paxCount = paxMatch ? Math.max(1, Number.parseInt(paxMatch[1], 10)) : 1

    const rawMiles = milesMatch ? Number.parseInt(milesMatch[1].replace(/,/g, ''), 10) : null
    const mileageCost =
      rawMiles !== null && Number.isFinite(rawMiles)
        ? Math.round(rawMiles / paxCount)
        : null

    let fees: string | null = null
    if (feesMatch) {
      const currency = feesMatch[1].toUpperCase()
      const rawAmount = Number.parseFloat(feesMatch[2].replace(/,/g, ''))
      if (Number.isFinite(rawAmount)) {
        const perPax = rawAmount / paxCount
        const formatted = Number.isInteger(perPax) ? String(perPax) : perPax.toFixed(2)
        fees = `${formatted} ${currency}`
      }
    }

    const pricingBasis: PricingBasis | null =
      mileageCost !== null || fees !== null ? 'per_passenger' : null

    return { mileageCost, fees, pricingBasis }
  }

  private parseHtmlAvailability(
    $: cheerio.CheerioAPI,
    row: Parameters<cheerio.CheerioAPI>[0],
    columns: Cabin[]
  ): Map<Cabin, boolean> {
    const map = new Map<Cabin, boolean>()
    const cols = $(row).find('td')

    columns.forEach((cabin, i) => {
      const cellText = $(cols.get(i)).text()
      const status = normalizeAvailabilityStatus(cellText)
      if (status === 'open') {
        map.set(cabin, false)
      } else if (status === 'waitlisted') {
        map.set(cabin, true)
      }
    })

    return map
  }

  private parseTimeAndCity(
    $: cheerio.CheerioAPI,
    el: Parameters<cheerio.CheerioAPI>[0] | undefined,
    airportMap: Map<string, string>
  ): { time: string; lagDays: number; city: string } {
    if (!el) {
      throw new ParserError('Missing NH time/city element')
    }
    const fields = $(el).find('div.designTd')
    if (fields.length !== 2) {
      throw new ParserError(`Invalid NH time/city structure`)
    }
    const strTime = $(fields.get(0)).text().trim()
    const strCity = $(fields.get(1)).clone().children().remove().end().text().trim()

    const timeMatch = RE_TIME.exec(strTime)
    if (!timeMatch) {
      throw new ParserError(`Failed to parse NH flight time: "${strTime}"`)
    }
    const lagMatch = RE_LAG_DAYS.exec(strTime.slice(timeMatch.index + timeMatch[0].length))
    const lagDays = lagMatch ? Number.parseInt(lagMatch[1], 10) : 0

    return {
      time: timeMatch[0],
      lagDays,
      city: this.resolveAirportCode(strCity, airportMap)
    }
  }

  private parseFlightInfo(
    $: cheerio.CheerioAPI,
    el: Parameters<cheerio.CheerioAPI>[0] | undefined
  ): { airline: string; flight: string; aircraft: string | null } {
    if (!el) {
      throw new ParserError('Missing NH flight info element')
    }
    const fields = $(el).find('div.designTd')
    if (fields.length !== 2) {
      throw new ParserError('Invalid NH flight info structure')
    }
    const flight = $(fields.get(0)).text().trim().toUpperCase()
    const strOther = $(fields.get(1)).text().trim()
    return {
      airline: flight.slice(0, 2),
      flight,
      aircraft: this.resolveAircraft(strOther)
    }
  }

  private parseAnaDate(str: string, referenceDate: string): string {
    const m = RE_DATE.exec(str)
    if (m) {
      let dt = DateTime.fromFormat(m[0], 'MMM d', { zone: 'utc' })
      if (!dt.isValid && m[0].toLowerCase() === 'feb 29') {
        dt = DateTime.fromFormat(`${m[0]} ${new Date().getUTCFullYear() + 1}`, 'MMM d yyyy', {
          zone: 'utc'
        })
      }
      if (dt.isValid) {
        const iso = closestYear(dt.toISODate()!, referenceDate).toISODate()
        if (iso && validDate(iso)) {
          return iso
        }
      }
    }
    throw new ParserError(`Failed to parse NH date: "${str}"`)
  }

  private parseJson(raw: unknown, airportMap: Map<string, string>): Flight[] {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ParserError('Invalid NH JSON results payload')
    }
    const payload = raw as NhJsonPayload
    if (payload.error) {
      throw new ParserError(payload.error)
    }
    if (payload.errors && payload.errors.length > 0) {
      throw new ParserError(payload.errors[0]?.message ?? 'NH JSON response reported errors')
    }
    if (payload.status === 'error') {
      throw new ParserError('NH JSON response status is error')
    }

    const flightEntries: NhJsonFlight[] = []
    if (Array.isArray(payload.bounds)) {
      for (const b of payload.bounds) {
        if (Array.isArray(b.flights)) {
          flightEntries.push(...b.flights)
        }
      }
    } else if (Array.isArray(payload.flights)) {
      flightEntries.push(...payload.flights)
    } else {
      throw new ParserError('Unexpected NH JSON response structure: missing bounds or flights')
    }

    const flights: Flight[] = []

    for (const entry of flightEntries) {
      if (!Array.isArray(entry.segments) || entry.segments.length === 0) {
        throw new ParserError('NH JSON flight entry is missing segments')
      }

      const segments = entry.segments.map((seg) => {
        const flight = seg.flight.trim().toUpperCase()
        return new Segment({
          flight,
          airline: (seg.airline ?? flight.slice(0, 2)).trim().toUpperCase(),
          aircraft: this.resolveAircraft(seg.aircraft),
          fromCity: this.resolveAirportCode(seg.fromCity, airportMap),
          toCity: this.resolveAirportCode(seg.toCity, airportMap),
          date: seg.date,
          departure: seg.departure,
          arrival: seg.arrival,
          lagDays: seg.lagDays ?? 0,
          stops: seg.stops ?? 0,
          cabin: seg.cabin ?? null
        })
      })

      const partner = this.isPartner(segments)
      const awards: Award[] = []

      for (const offer of entry.offers ?? []) {
        const norm = normalizeAvailabilityStatus(offer.status)
        if (norm !== 'open' && norm !== 'waitlisted') {
          continue
        }
        const fare = this.findFare(offer.cabin)
        if (!fare) {
          throw new ParserError(`Missing NH fare definition for cabin ${offer.cabin}`)
        }

        const hasExact =
          Boolean(offer.exact) &&
          typeof offer.seatsAvailable === 'number' &&
          Number.isInteger(offer.seatsAvailable) &&
          offer.seatsAvailable > 0

        const cabins =
          offer.cabins && offer.cabins.length === segments.length
            ? offer.cabins
            : segments.map((s) => s.cabin ?? offer.cabin)

        awards.push(
          new Award(
            {
              engine: this.id,
              partner,
              cabins,
              fare,
              quantity: hasExact ? offer.seatsAvailable! : this.query.quantity,
              requestedPassengers: this.query.quantity,
              exact: hasExact,
              waitlisted: norm === 'waitlisted',
              mileageCost: offer.mileageCost ?? null,
              fees: offer.fees ?? null,
              pricingBasis: offer.pricingBasis ?? null
            },
            null,
            this.config
          )
        )
      }

      if (awards.length > 0) {
        flights.push(new Flight(segments, awards))
      }
    }

    return flights
  }
}

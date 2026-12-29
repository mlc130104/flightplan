import * as cheerio from 'cheerio'
import { DateTime } from 'luxon'

import { Award } from '../../core/Award.js'
import { Flight } from '../../core/Flight.js'
import { Parser, ParserError } from '../../core/Parser.js'
import { computeLongestSegmentCabin } from '../../core/parserUtils.js'
import type { Results } from '../../core/Results.js'
import { Segment } from '../../core/Segment.js'
import { daysBetween, validAirportCode } from '../../core/utils.js'
import type { Cabin } from '../../types.js'

export interface BaQuoteEntry {
  avios: number
  cashAmount: number | null
  cashCurrency: string | null
  feesText: string | null
  totalForPax: number
}

export interface BaQuotesSidecar {
  byKey?: Record<string, BaQuoteEntry>
  byRadioId?: Record<string, BaQuoteEntry>
}

export const BA_CABIN_CODE_TO_CANONICAL: Record<string, Cabin> = {
  M: 'economy',
  W: 'premium',
  C: 'business',
  F: 'first'
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12
}

const RE_TIME = /\b(\d{1,2}:\d{2})\b/
const RE_DAY_MON = /\b(\d{1,2})\s+([A-Za-z]{3})\b/
const RE_SEATS_LEFT = /\b(\d+)\s+LEFT\b/i
const RE_FLIGHT_DESIG = /\b([A-Z0-9]{2})\s*0*(\d{1,4})\b/
const RE_RADIO_CABIN = /CabinCode([MWCF])$/i
const RE_OPTION_SEG_RBD =
  /([A-Z0-9]{2}\d{1,4})([A-Z])(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)/g
const RE_AVIOS_PRICE =
  /([\d,]+)\s*Avios(?:\s*\+\s*(?:([£$€])|([A-Z]{3})\s*)?([\d,]+(?:\.\d+)?)\s*([A-Z]{3})?)?/i

const CURRENCY_SYMBOL_MAP: Record<string, string> = {
  '£': 'GBP',
  '$': 'USD',
  '€': 'EUR'
}

export function buildBaQuoteKey(params: {
  carriers: readonly string[]
  airports: readonly string[]
  offPeak: boolean
  baCabinCode: string
}): string {
  return [
    params.carriers.map((c) => c.toUpperCase()).join('-'),
    params.airports.map((a) => a.toUpperCase()).join('-'),
    params.offPeak ? 'offpeak' : 'peak',
    params.baCabinCode.toUpperCase()
  ].join('|')
}

export function parseBaPriceText(text: string, quantity = 1): BaQuoteEntry | null {
  const m = text.replace(/\s+/g, ' ').trim().match(RE_AVIOS_PRICE)
  if (!m) return null

  const rawAvios = Number(m[1].replace(/,/g, ''))
  if (!Number.isFinite(rawAvios) || rawAvios <= 0) return null

  const pax = Math.max(1, quantity)
  const sym = m[2]
  const leadingCurr = m[3]
  const rawCash = m[4] ? Number(m[4].replace(/,/g, '')) : null
  const trailingCurr = m[5]
  const cashCurrency =
    (trailingCurr || leadingCurr || (sym ? CURRENCY_SYMBOL_MAP[sym] : null))?.toUpperCase() ?? null

  const perPaxCash =
    rawCash !== null && Number.isFinite(rawCash) && rawCash >= 0 ? rawCash / pax : null
  const feesText =
    perPaxCash !== null && cashCurrency
      ? `${perPaxCash.toFixed(2).replace(/\.00$/, '')} ${cashCurrency}`
      : null

  return {
    avios: Math.round(rawAvios / pax),
    cashAmount: perPaxCash !== null ? Number(perPaxCash.toFixed(2)) : null,
    cashCurrency,
    feesText,
    totalForPax: pax
  }
}

export function extractBaSegmentRbds(radioValue: string): string[] {
  const rbds: string[] = []
  RE_OPTION_SEG_RBD.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = RE_OPTION_SEG_RBD.exec(radioValue)) !== null) {
    rbds.push(match[2].toUpperCase())
  }
  return rbds
}

function normalizeBaCabinName(raw: string | undefined, fallback: Cabin): Cabin {
  const lower = (raw ?? '').trim().toLowerCase()
  if (!lower || lower === 'na' || lower === 'n/a') return fallback
  if (lower.includes('first')) return 'first'
  if (lower.includes('club') || lower.includes('business')) return 'business'
  if (lower.includes('world traveller plus') || lower.includes('premium')) return 'premium'
  if (lower.includes('traveller') || lower.includes('economy') || lower.includes('coach')) {
    return 'economy'
  }
  return fallback
}

function resolveDayMonthToIso(rawDate: string, anchorDateIso: string): string | null {
  const m = rawDate.trim().match(RE_DAY_MON)
  if (!m) return null
  const day = Number(m[1])
  const month = MONTH_MAP[m[2].toLowerCase()]
  if (!month || day < 1 || day > 31) return null

  const anchor = DateTime.fromISO(anchorDateIso, { zone: 'utc' })
  const baseYear = anchor.isValid ? anchor.year : DateTime.utc().year
  let best = DateTime.utc(baseYear, month, day)
  if (anchor.isValid) {
    for (const candidateYear of [baseYear - 1, baseYear, baseYear + 1]) {
      const dt = DateTime.utc(candidateYear, month, day)
      if (dt.isValid && Math.abs(dt.diff(anchor, 'days').days) < Math.abs(best.diff(anchor, 'days').days)) {
        best = dt
      }
    }
  }
  return best.isValid ? best.toISODate() : null
}

function extractAirportIata($el: cheerio.Cheerio<any>): string | null {
  const cloned = $el.clone()
  cloned.find('span').remove()
  const code = cloned.text().trim().toUpperCase().slice(0, 3)
  return validAirportCode(code) ? code : null
}

function formatPerPaxFeesFromQuote(quote: BaQuoteEntry, queryQty: number): {
  mileageCost: number
  fees: string | null
} {
  // Quotes created via `parseBaPriceText` are already per-passenger; if a caller stored raw total, respect `totalForPax`.
  const divisor = quote.totalForPax > 1 && quote.totalForPax === queryQty ? 1 : 1
  const mileageCost = Math.round(quote.avios / divisor)
  if (quote.feesText) {
    return { mileageCost, fees: quote.feesText }
  }
  if (quote.cashAmount !== null && quote.cashCurrency) {
    return {
      mileageCost,
      fees: `${quote.cashAmount.toFixed(2).replace(/\.00$/, '')} ${quote.cashCurrency}`
    }
  }
  return { mileageCost, fees: null }
}

interface ParsedBaSegment {
  airline: string
  flight: string
  fromCity: string
  toCity: string
  date: string
  departure: string
  arrival: string
  lagDays: number
  offPeak: boolean
  cabinNamesByBaCode: Partial<Record<'M' | 'W' | 'C' | 'F', string>>
}

export class BAParser extends Parser {
  parse(results: Results): Array<Flight | Award> {
    const rawHtml =
      results.contents('html', 'results') ??
      (results.assets.html[0] ? results.contents('html', results.assets.html[0].name) : null)

    let $: cheerio.CheerioAPI | null = null
    if (typeof rawHtml === 'function') {
      $ = rawHtml as cheerio.CheerioAPI
    } else if (typeof rawHtml === 'string' && rawHtml.trim().length > 0) {
      $ = cheerio.load(rawHtml)
    }

    if (!$) {
      throw new ParserError('Missing or invalid BA (British Airways) HTML results asset')
    }

    const sidecarRaw = results.contents('json', 'quotes')
    const quotesSidecar: BaQuotesSidecar | null =
      sidecarRaw && typeof sidecarRaw === 'object' && !Array.isArray(sidecarRaw)
        ? (sidecarRaw as BaQuotesSidecar)
        : null

    const hasSelectionForm = $('#flt_selection_form').length > 0
    const rows = $('tr.journeyOptions')

    if (!hasSelectionForm && rows.length === 0) {
      const pageText = $('body').text()
      if (/access denied|queue-?it|verify you are human/i.test(pageText)) {
        throw new ParserError('BA response returned WAF / Queue-IT / Access Denied page')
      }
      if (/no availability|no flights available|could not find any flights/i.test(pageText)) {
        return []
      }
      throw new ParserError('Unexpected BA HTML page structure: missing #flt_selection_form')
    }

    if (rows.length === 0) {
      return []
    }

    // Optional inline quote fallback (e.g. single-file offline HTML where one radio was clicked before save)
    const inlineQuoteText = $('#priceDetails .totalPriceAviosTxt').first().text().trim()
    const inlineQuote = inlineQuoteText
      ? parseBaPriceText(inlineQuoteText, this.query.quantity)
      : null
    const checkedRadioId = $('input.cabinSelector:checked').first().attr('id') ?? null

    const flights: Flight[] = []

    rows.each((_, trEl) => {
      const parsed = this.parseJourneyRow($, $(trEl), quotesSidecar, inlineQuote, checkedRadioId)
      if (parsed) {
        flights.push(parsed)
      }
    })

    return flights
  }

  private parseJourneyRow(
    $: cheerio.CheerioAPI,
    $tr: cheerio.Cheerio<any>,
    quotesSidecar: BaQuotesSidecar | null,
    inlineQuote: BaQuoteEntry | null,
    checkedRadioId: string | null
  ): Flight | null {
    const segEls = $tr.find('.travel-time-detail')
    if (segEls.length === 0) return null

    const parsedSegments: ParsedBaSegment[] = []

    segEls.each((_, segEl) => {
      const $seg = $(segEl)
      const depTimeMatch = $seg.find('.departtime').first().text().match(RE_TIME)
      const arrTimeMatch = $seg.find('.arrivaltime').first().text().match(RE_TIME)
      const depDateIso = resolveDayMonthToIso(
        $seg.find('.departdate').first().text(),
        this.query.departDate
      )
      const arrDateIso = resolveDayMonthToIso(
        $seg.find('.arrivaldate').first().text(),
        depDateIso ?? this.query.departDate
      )
      const fromCity = extractAirportIata($seg.find('.departure .airportCodeLink').first())
      const toCity = extractAirportIata($seg.find('.arrival .airportCodeLink').first())

      const mktCarrier = (
        $seg.find('input[id^="hdnCarrierCodeSB"]').first().attr('value') ?? ''
      )
        .trim()
        .toUpperCase()
      const opCarrier = (
        $seg.find('input[id^="hdnOperatingCarrierCodeSB"]').first().attr('value') ?? mktCarrier
      )
        .trim()
        .toUpperCase()
      const flightText = $seg.find('.career-and-flight').first().text().replace(/\s+/g, ' ').trim()
      const flightMatch = flightText.match(RE_FLIGHT_DESIG)

      if (
        !depTimeMatch ||
        !arrTimeMatch ||
        !depDateIso ||
        !arrDateIso ||
        !fromCity ||
        !toCity ||
        !flightMatch
      ) {
        return
      }

      const carrier = mktCarrier || flightMatch[1].toUpperCase()
      const flightDesignator = `${flightMatch[1].toUpperCase()}${flightMatch[2]}`
      const offPeak = $seg.find('.off-peak-indicator').length > 0

      const cabinNamesByBaCode: Partial<Record<'M' | 'W' | 'C' | 'F', string>> = {}
      $seg.find('.cabinName span[data-cabin]').each((__, spEl) => {
        const code = ($(spEl).attr('data-cabin') ?? '').trim().toUpperCase() as
          | 'M'
          | 'W'
          | 'C'
          | 'F'
        if (code in BA_CABIN_CODE_TO_CANONICAL) {
          cabinNamesByBaCode[code] = $(spEl).text().replace(/\s+/g, ' ').trim()
        }
      })

      parsedSegments.push({
        airline: opCarrier || carrier,
        flight: flightDesignator,
        fromCity,
        toCity,
        date: depDateIso,
        departure: depTimeMatch[1].padStart(5, '0'),
        arrival: arrTimeMatch[1].padStart(5, '0'),
        lagDays: daysBetween(depDateIso, arrDateIso),
        offPeak,
        cabinNamesByBaCode
      })
    })

    if (parsedSegments.length === 0 || parsedSegments.length !== segEls.length) {
      return null
    }

    const provisionalSegments = parsedSegments.map(
      (s) =>
        new Segment({
          airline: s.airline,
          flight: s.flight,
          fromCity: s.fromCity,
          toCity: s.toCity,
          date: s.date,
          departure: s.departure,
          arrival: s.arrival,
          lagDays: s.lagDays,
          stops: 0,
          cabin: 'economy'
        })
    )

    const partner = this.isPartner(provisionalSegments)
    if (!this.query.partners && partner) {
      return null
    }

    const rowOffPeak = parsedSegments.every((s) => s.offPeak)
    const carriers = parsedSegments.map((s) => s.airline)
    const airports = [
      parsedSegments[0].fromCity,
      ...parsedSegments.map((s) => s.toCity)
    ]

    const awards: Award[] = []
    let primarySegCabins: Cabin[] | null = null
    let primaryRbds: string[] = []

    $tr.find('button.flight-cabin-detail.seats-available').each((_, btnEl) => {
      const $btn = $(btnEl)
      if ($btn.attr('aria-disabled') === 'true' || $btn.find('.noAvlbl').length > 0) {
        return
      }

      const $radio = $btn.find('input.cabinSelector[type="radio"]').first()
      const radioId = ($radio.attr('id') ?? '').trim()
      const radioVal = ($radio.attr('value') ?? '').trim()
      const radioCabinMatch = radioId.match(RE_RADIO_CABIN)

      let baCabinCode: 'M' | 'W' | 'C' | 'F' | null = radioCabinMatch
        ? (radioCabinMatch[1].toUpperCase() as 'M' | 'W' | 'C' | 'F')
        : null

      if (!baCabinCode) {
        const travelClass = $btn.find('.travel-class').first().text().trim().toLowerCase()
        if (travelClass.includes('first')) baCabinCode = 'F'
        else if (travelClass.includes('business') || travelClass.includes('club')) baCabinCode = 'C'
        else if (travelClass.includes('premium')) baCabinCode = 'W'
        else if (travelClass.includes('economy') || travelClass.includes('traveller')) {
          baCabinCode = 'M'
        }
      }

      if (!baCabinCode) return

      const baseCabin = BA_CABIN_CODE_TO_CANONICAL[baCabinCode]
      const seatsText = $btn.find('.message-number-of-seats').first().text().trim()
      const seatsMatch = seatsText.match(RE_SEATS_LEFT)

      let quantity = this.query.quantity
      let exact = false
      if (seatsMatch) {
        const rem = Number(seatsMatch[1])
        if (!Number.isFinite(rem) || rem <= 0 || rem < this.query.quantity) {
          return
        }
        quantity = rem
        exact = true
      }

      const segCabins = parsedSegments.map((s) =>
        normalizeBaCabinName(s.cabinNamesByBaCode[baCabinCode!], baseCabin)
      )
      const headlineCabin =
        computeLongestSegmentCabin(provisionalSegments, segCabins) ?? baseCabin

      const fare = this.findFare(headlineCabin, rowOffPeak) ?? this.findFare(headlineCabin)
      if (!fare) return

      const quoteKey = buildBaQuoteKey({
        carriers,
        airports,
        offPeak: rowOffPeak,
        baCabinCode
      })

      const matchedQuote =
        (radioId && quotesSidecar?.byRadioId?.[radioId]) ||
        quotesSidecar?.byKey?.[quoteKey] ||
        (radioId && checkedRadioId === radioId ? inlineQuote : null) ||
        null

      const pricing = matchedQuote
        ? formatPerPaxFeesFromQuote(matchedQuote, this.query.quantity)
        : { mileageCost: null, fees: null }

      const rbds = extractBaSegmentRbds(radioVal)
      if (!primarySegCabins) {
        primarySegCabins = segCabins
        primaryRbds = rbds
      }

      awards.push(
        new Award({
          engine: this.id,
          partner,
          fare,
          cabins: segCabins,
          quantity,
          requestedPassengers: this.query.quantity,
          exact,
          waitlisted: false,
          mileageCost: pricing.mileageCost,
          fees: pricing.fees,
          pricingBasis: 'per_passenger'
        })
      )
    })

    if (awards.length === 0 || !primarySegCabins) {
      return null
    }

    const finalSegments = parsedSegments.map(
      (s, idx) =>
        new Segment({
          airline: s.airline,
          flight: s.flight,
          fromCity: s.fromCity,
          toCity: s.toCity,
          date: s.date,
          departure: s.departure,
          arrival: s.arrival,
          lagDays: s.lagDays,
          stops: 0,
          cabin: primarySegCabins![idx] ?? 'economy',
          bookingCode: primaryRbds[idx] ?? null
        })
    )

    return new Flight(finalSegments, awards)
  }
}

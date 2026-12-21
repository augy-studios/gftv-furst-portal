// Country names as FURST writes them in server messages: share pages, preview
// cards, Telegram and the calendar feed. Taiwan's name always carries an
// asterisk ("Taiwan*", "台湾*"), for the reason given on the About page
// (/about#taiwan). js/format.js does the same in the browser.
//
// The asterisk goes on names that are shown, never on country codes, stored
// rows, search text or anything compared.

// The country codes whose name carries the asterisk. Only Taiwan.
const ASTERISK_COUNTRIES = new Set(['tw']);
// What is added to such a name.
export const COUNTRY_ASTERISK = '*';
// Trailing marks the sheet adds to some region names, like the stars in "Taiwan**".
const REGION_DECORATION = /[^\p{L}\p{N})]+$/u;

// True when a country's name is written with the asterisk.
export function hasCountryAsterisk(code) {
  if (!code) {
    return false;
  }
  return ASTERISK_COUNTRIES.has(String(code).trim().toLowerCase());
}

// The name with the asterisk added when the country is one that has it;
// an empty name stays empty.
export function withCountryAsterisk(name, code) {
  if (!name) {
    return name;
  }
  if (hasCountryAsterisk(code) && !String(name).endsWith(COUNTRY_ASTERISK)) {
    return `${name}${COUNTRY_ASTERISK}`;
  }
  return name;
}

// A region name without the marks the sheet sometimes adds ("Taiwan**").
export function cleanRegion(region) {
  if (!region) {
    return '';
  }
  return String(region).trim().replace(REGION_DECORATION, '').trim();
}

// The place of a con in one line: the sheet's region (without its marks)
// when it says more than the country's name, otherwise the country's name
// with its asterisk. countryName is the country's plain name in the wanted
// language ('' when there is none). Used where one name is shown, such as
// the calendar feed's LOCATION and the English half of the digest.
export function placeName(region, code, countryName) {
  const cleanName = cleanRegion(region);
  if (!countryName) {
    return cleanName;
  }
  if (!cleanName || cleanName.toLowerCase() === String(countryName).toLowerCase()) {
    return withCountryAsterisk(countryName, code);
  }
  return cleanName;
}

// The plain name of a two letter country code in a language tag ("my" in
// "en-SG" is "Malaysia"), with no asterisk, or '' when Intl cannot name it.
export function plainCountryName(code, languageTag) {
  if (!code) {
    return '';
  }
  const cleanCode = String(code).trim();
  if (!/^[A-Za-z]{2}$/.test(cleanCode)) {
    return '';
  }
  const upperCaseCode = cleanCode.toUpperCase();
  try {
    const name = new Intl.DisplayNames([languageTag], { type: 'region' }).of(upperCaseCode);
    if (name && name !== upperCaseCode) {
      return name;
    }
  } catch {
    // Not a code or a language Intl knows.
  }
  return '';
}

// A country's name in a language tag as it is shown, with the asterisk where
// the country has one ("Taiwan*"), or '' when Intl cannot name it.
export function shownCountryName(code, languageTag) {
  return withCountryAsterisk(plainCountryName(code, languageTag), code);
}

// Facts the page looks up before the model answers. A small model answers from
// memory and fills gaps with guesses, so for the kinds of questions it gets
// wrong most, the page finds the facts itself and hands them to the model.
// Every service here is free, needs no key and allows requests from a browser.
//
// - Today's date and time: from the visitor's device, when the question needs it.
// - Math: worked out here, with no eval, when the question has a calculation.
// - Weather: Open-Meteo (open-meteo.com), for weather questions. With no place
//   named, the device's location, named with OpenStreetMap's Nominatim.
// - Word meanings: Free Dictionary API (dictionaryapi.dev), then Wiktionary, for
//   "what does X mean".
// - Everything else factual: a short Wikipedia summary of the best match.

const LOOKUP_TIMEOUT_MS = 5000;
const LOCATION_TIMEOUT_MS = 10000;

async function fetchJsonOnce(url, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// One more try, with longer to wait, when a lookup times out or the
// connection drops. In slow mode the model loading into memory keeps the
// phone busy enough for a first try to run out of time.
async function fetchJson(url) {
  try {
    return await fetchJsonOnce(url, LOOKUP_TIMEOUT_MS);
  } catch (err) {
    if (/HTTP \d/.test(String(err))) throw err;
    return fetchJsonOnce(url, LOOKUP_TIMEOUT_MS * 2);
  }
}

// ---------- Date and time ----------

export function dateFact(now = new Date()) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = now.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `Today is ${date}, and the time is ${time}${zone ? ` (${zone})` : ''}.`;
}

// "What time is it?", "What's today's date?", "What day is it?": answered
// from the device's clock.
export function dateTimeAnswer(question, now = new Date()) {
  const q = question.trim().toLowerCase().replace(/['’]/g, '').replace(/[?.!]+$/, '');
  if (/^(what|whats)( is)? (the )?(current )?time( is it)?( now| right now)?$|^what time is it( now| right now)?$|^(the )?(current )?time( now| right now)?$/.test(q)) {
    return `It's ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`;
  }
  if (
    /^(what|whats)( is)? (the |todays )?date( today)?$|^what day is (it|today)( today)?$|^what is today$|^whats today$|^(what|whats)( is)? today(s date)?$|^(the |todays )?date( today)?$|^(what )?day( is it)?( today)?$|^today$/.test(q)
  ) {
    return `Today is ${now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`;
  }
  if (/^what (year|month) is it$/.test(q)) {
    const year = /year/.test(q);
    return `It's ${now.toLocaleDateString('en-US', year ? { year: 'numeric' } : { month: 'long', year: 'numeric' })}.`;
  }
  return null;
}

// ---------- Unit conversions ----------

// Each unit: its group and how many base units (meters, grams, liters, m/s) one is.
const UNITS = {};
function addUnit(names, group, size, label) {
  for (const name of names) UNITS[name] = { group, size, label };
}
addUnit(['mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres'], 'length', 0.001, 'millimeters');
addUnit(['cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres'], 'length', 0.01, 'centimeters');
addUnit(['m', 'meter', 'meters', 'metre', 'metres'], 'length', 1, 'meters');
addUnit(['km', 'kms', 'kilometer', 'kilometers', 'kilometre', 'kilometres'], 'length', 1000, 'kilometers');
addUnit(['in', 'inch', 'inches'], 'length', 0.0254, 'inches');
addUnit(['ft', 'foot', 'feet'], 'length', 0.3048, 'feet');
addUnit(['yd', 'yard', 'yards'], 'length', 0.9144, 'yards');
addUnit(['mi', 'mile', 'miles'], 'length', 1609.344, 'miles');
addUnit(['g', 'gram', 'grams'], 'mass', 1, 'grams');
addUnit(['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms'], 'mass', 1000, 'kilograms');
addUnit(['oz', 'ounce', 'ounces'], 'mass', 28.349523125, 'ounces');
addUnit(['lb', 'lbs', 'pound', 'pounds'], 'mass', 453.59237, 'pounds');
addUnit(['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres'], 'volume', 0.001, 'milliliters');
addUnit(['l', 'liter', 'liters', 'litre', 'litres'], 'volume', 1, 'liters');
addUnit(['tsp', 'teaspoon', 'teaspoons'], 'volume', 0.00492892159375, 'teaspoons');
addUnit(['tbsp', 'tablespoon', 'tablespoons'], 'volume', 0.01478676478125, 'tablespoons');
addUnit(['fl oz', 'fluid ounce', 'fluid ounces'], 'volume', 0.0295735295625, 'fluid ounces');
addUnit(['cup', 'cups'], 'volume', 0.2365882365, 'cups');
addUnit(['pint', 'pints'], 'volume', 0.473176473, 'pints');
addUnit(['quart', 'quarts'], 'volume', 0.946352946, 'quarts');
addUnit(['gal', 'gallon', 'gallons'], 'volume', 3.785411784, 'gallons');
addUnit(['mph', 'miles per hour'], 'speed', 0.44704, 'miles per hour');
addUnit(['kph', 'km/h', 'kmh', 'kilometers per hour', 'kilometres per hour'], 'speed', 1 / 3.6, 'kilometers per hour');
addUnit(['f', '°f', 'fahrenheit', 'degrees f', 'degrees fahrenheit'], 'temperature', 'F', 'degrees Fahrenheit');
addUnit(['c', '°c', 'celsius', 'centigrade', 'degrees c', 'degrees celsius'], 'temperature', 'C', 'degrees Celsius');
addUnit(['k', 'kelvin', 'kelvins'], 'temperature', 'K', 'kelvin');

const unitOf = (text) => UNITS[text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^(a|an|one)\s+/, '')];

function toCelsius(value, unit) {
  return unit === 'C' ? value : unit === 'F' ? ((value - 32) * 5) / 9 : value - 273.15;
}
function fromCelsius(value, unit) {
  return unit === 'C' ? value : unit === 'F' ? (value * 9) / 5 + 32 : value + 273.15;
}

// "10 miles to km", "convert 72 F to C", "how many cups in a gallon",
// "how many feet is 3 meters". Returns { from, to, value, result } or null.
export function unitConversion(question) {
  const q = question.trim().toLowerCase().replace(/[?!]+$/, '').replace(/,(?=\d{3}\b)/g, '');
  const number = '(-?\\d+(?:\\.\\d+)?)';
  const unit = "([a-z°/][a-z°/ ]*?)";
  const shapes = [
    // "convert 10 miles to km", "what is 72 f in c", "10 miles in kilometers"
    [new RegExp(`^(?:convert |what is |whats |what's |how much is |how many \\w+ (?:is|are) )?${number}\\s*${unit}\\s+(?:to|in|into|as)\\s+${unit}$`), (m) => [m[1], m[2], m[3]]],
    // "how many cups in a gallon", "how many feet in 3 meters"
    [new RegExp(`^how many ${unit} (?:are )?(?:in|is|are) (?:a |an |one )?${number}?\\s*${unit}$`), (m) => [m[2] || '1', m[3], m[1]]],
  ];
  for (const [pattern, pick] of shapes) {
    const m = q.match(pattern);
    if (!m) continue;
    const [amount, fromText, toText] = pick(m);
    const from = unitOf(fromText);
    const to = unitOf(toText);
    if (!from || !to || from.group !== to.group || from === to) continue;
    const value = Number(amount);
    const result =
      from.group === 'temperature'
        ? fromCelsius(toCelsius(value, from.size), to.size)
        : (value * from.size) / to.size;
    return { value, from: from.label, to: to.label, result };
  }
  return null;
}

// "1 gallon", "1 foot", "1 degree Celsius", but "2 gallons".
function unitName(label, value) {
  if (value !== 1) return label;
  if (label === 'feet') return 'foot';
  if (/per hour$|^kelvin$/.test(label)) return label;
  return label.replace(/^degrees/, 'degree').replace(/(inch)es$/, '$1').replace(/s$/, '');
}

// About 4 significant digits, so small values stay visible ("0.000001
// kilometers"), and very small ones use powers of ten.
function roundNice(value) {
  const size = Math.abs(value);
  if (size === 0) return '0';
  if (size >= 100) return (Math.round(value * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (size >= 1e-6) return value.toLocaleString('en-US', { maximumSignificantDigits: 4 });
  return value.toExponential(3).replace(/\.?0+e/, 'e');
}

// ---------- Math ----------

const WORD_OPERATORS = [
  [/\bto the power of\b/g, '^'],
  [/\bmultiplied by\b/g, '*'],
  [/\bdivided by\b/g, '/'],
  [/\btimes\b/g, '*'],
  [/\bplus\b/g, '+'],
  [/\bminus\b/g, '-'],
  [/\bover\b/g, '/'],
  [/(\d)\s*[x×]\s*(?=\d)/g, '$1*'],
  [/÷/g, '/'],
];

// Turns "what is 15% of 80" into "15%*80" and "12 squared" into "12^2".
function normalizeMath(text) {
  let s = ` ${text.toLowerCase().replace(/,(?=\d{3}\b)/g, '')} `;
  // "$45.50" is just 45.50 to the calculator.
  s = s.replace(/\$(?=\d)/g, '');
  // "15% of 90" and "a 20% tip on 45" both mean multiply.
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:%|percent)\s+(?:tip\s+)?(?:of|on)\s+/g, '$1%*');
  s = s.replace(/\b(?:square root of|sqrt|square root)\s+(\d+(?:\.\d+)?)/g, 'sqrt($1)');
  s = s.replace(/(\d+(?:\.\d+)?)\s+squared\b/g, '$1^2');
  s = s.replace(/(\d+(?:\.\d+)?)\s+cubed\b/g, '$1^3');
  for (const [pattern, replacement] of WORD_OPERATORS) s = s.replace(pattern, replacement);
  return s;
}

function tokenize(expr) {
  const tokens = [];
  const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|(sqrt)|([-+*/^%()]))/y;
  let match;
  while (re.lastIndex < expr.length) {
    const start = re.lastIndex;
    match = re.exec(expr);
    if (!match || match.index !== start) {
      if (/^\s*$/.test(expr.slice(start))) break;
      return null;
    }
    if (match[1] !== undefined) tokens.push({ type: 'num', value: parseFloat(match[1]) });
    else if (match[2]) tokens.push({ type: 'fn', value: 'sqrt' });
    else tokens.push({ type: 'op', value: match[3] });
  }
  return tokens;
}

// A small recursive-descent calculator: + - * / ^ % and sqrt().
function evaluate(tokens) {
  let i = 0;
  const peek = () => tokens[i];
  const take = () => tokens[i++];

  function primary() {
    const t = take();
    if (!t) throw new Error('end');
    if (t.type === 'num') {
      let value = t.value;
      if (peek() && peek().value === '%') {
        take();
        value /= 100;
      }
      return value;
    }
    if (t.type === 'fn') {
      if (!peek() || peek().value !== '(') throw new Error('sqrt needs (');
      take();
      const inner = sum();
      if (!peek() || take().value !== ')') throw new Error('missing )');
      return Math.sqrt(inner);
    }
    if (t.value === '(') {
      const inner = sum();
      if (!peek() || take().value !== ')') throw new Error('missing )');
      return inner;
    }
    if (t.value === '-') return -power();
    if (t.value === '+') return power();
    throw new Error('unexpected');
  }
  function power() {
    const base = primary();
    if (peek() && peek().value === '^') {
      take();
      return base ** power();
    }
    return base;
  }
  function product() {
    let value = power();
    while (peek() && (peek().value === '*' || peek().value === '/')) {
      const op = take().value;
      const right = power();
      value = op === '*' ? value * right : value / right;
    }
    return value;
  }
  function sum() {
    let value = product();
    while (peek() && (peek().value === '+' || peek().value === '-')) {
      const op = take().value;
      const right = product();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }

  const result = sum();
  if (i !== tokens.length) throw new Error('extra input');
  return result;
}

function formatNumber(value) {
  if (Number.isInteger(value)) return value.toLocaleString('en-US');
  return parseFloat(value.toPrecision(12)).toLocaleString('en-US', { maximumFractionDigits: 10 });
}

// Finds a calculation in the question and works it out. Returns
// "12*34 = 408" or null when there is no calculation.
export function mathFact(question) {
  const normalized = normalizeMath(question);
  // A leading minus belongs to the number: "-5 + 3" is -2, not 8.
  const candidates =
    normalized.match(/(?:-\s*)?(?:sqrt|[\d.(])[\d\s.+\-*/^%()sqrt]*[\d)%]/g) || [];
  for (const raw of candidates.sort((a, b) => b.length - a.length)) {
    const expr = raw.trim();
    // A date like 12/25/2026 isn't a division.
    if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(expr)) continue;
    // A percentage alone ("20%") isn't a sum worth showing.
    if (/^-?\s*[\d.]+\s*%$/.test(expr)) continue;
    // Needs an operator between numbers, so "2026" or "3.5" alone don't count.
    if (!/\d\s*[-+*/^%]\s*[\d(.s-]|sqrt|\d%/.test(expr)) continue;
    const tokens = tokenize(expr);
    if (!tokens || tokens.length < 2) continue;
    try {
      const value = evaluate(tokens);
      if (!Number.isFinite(value)) continue;
      return `Calculator: ${expr.replace(/\s+/g, ' ')} = ${formatNumber(value)}`;
    } catch {
      // Not a calculation after all.
    }
  }
  return null;
}

// ---------- Weather ----------

const WEATHER_WORDS =
  /\b(weather|forecast|temperature|rain(ing|y)?|snow(ing|y)?|sunny|cloudy|humid(ity)?|windy|storm(y)?|hot|cold|umbrella|jacket|coat)\b/i;
// A weather word alone isn't enough: "What is rain?" or "the temperature of
// boiling water" are general questions. One of these says they want the
// conditions somewhere.
const CONDITIONS_CUE =
  /\b(today|tonight|tomorrow|now|currently|outside|this (morning|afternoon|evening|week|weekend)|next (week|few days)|will it|is it (going to )?|going to|should i (bring|wear|take))\b/i;
const WEEKDAYS = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday)';
const TIME_WORDS = new RegExp(
  `^(today|tonight|tomorrow|now|right now|this (morning|afternoon|evening|week|weekend)|next week|(the )?(morning|afternoon|evening|weekend|week)|fahrenheit|celsius|(this |next |on )?${WEEKDAYS})$`,
  'i'
);

// The first four codes describe the whole sky; the rest come and go.
const STEADY_CODES = new Set([0, 1, 2, 3]);

const WEATHER_CODES = {
  0: 'clear sky',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'fog',
  48: 'freezing fog',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'heavy drizzle',
  56: 'freezing drizzle',
  57: 'heavy freezing drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  66: 'freezing rain',
  67: 'heavy freezing rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  77: 'snow grains',
  80: 'light rain showers',
  81: 'rain showers',
  82: 'heavy rain showers',
  85: 'snow showers',
  86: 'heavy snow showers',
  95: 'thunderstorms',
  96: 'thunderstorms with hail',
  99: 'thunderstorms with heavy hail',
};

export function isWeatherQuestion(question) {
  if (/\b(weather|forecast)\b/i.test(question)) return true;
  return (
    WEATHER_WORDS.test(question) &&
    (CONDITIONS_CUE.test(question) || placeFromQuestion(question) !== null)
  );
}

// "weather in Clearfield, Utah tomorrow" -> "Clearfield, Utah"
// "is it raining in london" -> "london"
export function placeFromQuestion(question) {
  const text = question.replace(/[?!]+\s*$/, '');
  // Try each "in/for/at ..." phrase, so "the weather for tomorrow in Ogden"
  // finds Ogden after skipping "tomorrow".
  for (const match of text.matchAll(/\b(?:in|for|at|near|around)\s+(?=[a-z])/gi)) {
    const rest = text.slice(match.index + match[0].length).match(/^[a-z][\w .,'-]*/i);
    const place = rest && placeFrom(rest[0]);
    if (place) return place;
  }
  // No "in": "weather Clearfield Utah now" or "Ogden weather tomorrow".
  const after = text.match(/^(?:weather|forecast|temperature)\s+(?:for\s+|in\s+)?([a-z][\w .,'-]*)$/i);
  if (after) return placeFrom(after[1]);
  const before = text.match(/^([a-z][\w .,'-]*?)\s+(?:weather|forecast)\b/i);
  if (before && !/^(what|whats|what's|how|hows|how's|is|are|will|does|do|can|should|tell|give|show|the|local|current|today|tomorrow|any)\b/i.test(before[1])) {
    return placeFrom(before[1]);
  }
  return null;
}

function placeFrom(text) {
  // The place ends with its sentence: "in Clearfield, Utah. Which location..."
  // is just "Clearfield, Utah". "St.", "Mt." and "Ft." don't end a sentence.
  text = text.split(/(?<!\b(?:St|Mt|Ft|Pt))\.(?:\s|$)/i)[0];
  // A phrase that starts with a time word ("for tomorrow in Ogden") isn't the place.
  if (new RegExp(`^(today|tonight|tomorrow|now|this|next|the (morning|afternoon|evening|weekend|week)|${WEEKDAYS})\\b`, 'i').test(text)) {
    return null;
  }
  // Stop at words about time, which come after the place.
  const place = text
    .split(
      new RegExp(`\\s+(?:today|tonight|tomorrow|now|right now|this|next|on|over|during|later|in the|at the|${WEEKDAYS})\\b`, 'i')
    )[0]
    .replace(/^the\s+/i, '')
    .replace(/[\s,.]+$/, '')
    .trim();
  // "Christmas Day" is a day, not Christmas, Florida.
  if (!place || TIME_WORDS.test(place) || holidayIn(place) || /^(my|our|your|me|you|us|home|here|there|where|the moment|near|around|outside|like|right|currently|in|for|at|on)\b/i.test(place)) {
    return null;
  }
  return place;
}

const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
  CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri',
  MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio',
  OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
  VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  DC: 'District of Columbia',
};
// Longest first, so "West Virginia" is found before "Virginia".
const STATE_NAMES = Object.values(US_STATES).sort((a, b) => b.length - a.length);

// "salt lake City UT" -> { name: "salt lake City", region: "Utah" }
// "Clearfield, Utah" -> { name: "Clearfield", region: "Utah" }
// "Paris, France" -> { name: "Paris", region: "France" }
export function splitPlace(place) {
  const parts = place.split(',').map((part) => part.trim()).filter(Boolean);
  let name = parts[0] || '';
  let region = parts.slice(1).join(', ');
  if (!region) {
    // No comma: look for a state name or a two-letter state code at the end.
    const words = name.split(/\s+/);
    const last = words[words.length - 1] || '';
    const fullState = STATE_NAMES.find((state) =>
      new RegExp(`\\s${state.replace(/ /g, '\\s+')}$`, 'i').test(name)
    );
    if (fullState && words.length > fullState.split(' ').length) {
      region = fullState;
      name = name.replace(new RegExp(`\\s+${fullState.replace(/ /g, '\\s+')}$`, 'i'), '');
    } else if (words.length > 1 && US_STATES[last.toUpperCase()] && last.length === 2) {
      region = US_STATES[last.toUpperCase()];
      name = words.slice(0, -1).join(' ');
    }
  }
  // Each comma part is its own region ("Ontario, Canada"), with state codes spelled out.
  const regions = region
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (/^[A-Za-z]{2}$/.test(part) && US_STATES[part.toUpperCase()]) || part);
  return { name: name.trim(), region: regions.join(', '), regions };
}

const REGION_ALIASES = {
  usa: 'us',
  'united states of america': 'united states',
  uk: 'gb',
  'great britain': 'gb',
  england: 'england',
};

// "Clearfield, Utah" for places in the US, "London, England, United Kingdom" elsewhere.
function placeLabel(name, region, countryCode, country) {
  const parts = [name, region];
  if (String(countryCode).toLowerCase() !== 'us') parts.push(country);
  return parts.filter(Boolean).join(', ');
}

async function geocodeName(name) {
  const url =
    'https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&name=' +
    encodeURIComponent(name);
  const data = await fetchJson(url);
  return data.results || [];
}

async function geocode(place) {
  const { name, regions } = splitPlace(place);
  // Try the name as given, then with fewer words from the end, since the
  // geocoder only matches place names ("salt lake City UT" finds nothing).
  const words = name.split(/\s+/);
  let results = [];
  for (let n = words.length; n >= 1 && !results.length; n--) {
    results = await geocodeName(words.slice(0, n).join(' '));
  }
  // A result must match every region given ("Ontario" and "Canada").
  const wanted = regions.map((part) => REGION_ALIASES[part.toLowerCase()] || part.toLowerCase());
  const fieldsOf = (r) =>
    [r.admin1, r.admin2, r.country, r.country_code].filter(Boolean).map((f) => f.toLowerCase());
  const match =
    (wanted.length &&
      results.find((r) =>
        wanted.every((part) => fieldsOf(r).some((field) => field === part || field.startsWith(part)))
      )) ||
    // With a state or country given and no place there, a namesake elsewhere
    // (Clearfield, Pennsylvania for Clearfield, Utah) would be the wrong weather.
    (wanted.length ? null : results[0]);
  if (!match) return null;
  return { latitude: match.latitude, longitude: match.longitude, label: placeLabel(match.name, match.admin1, match.country_code, match.country) };
}

// The visitor's own location, rounded to about a kilometer for the forecast
// (all it needs), with the name of the town it's in. Kept for the rest of the visit, so
// follow-up questions use the same place without asking again.
let savedDeviceLocation = null;

async function deviceLocation() {
  if (savedDeviceLocation) return savedDeviceLocation;
  const position = await new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), {
      timeout: LOCATION_TIMEOUT_MS,
      maximumAge: 30 * 60 * 1000,
    });
  });
  if (!position) return null;
  const { latitude: exactLat, longitude: exactLon } = position.coords;
  const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
  const latitude = round(exactLat, 2);
  const longitude = round(exactLon, 2);
  // The town is looked up from a point rounded to about 100 meters instead: a
  // kilometer can land in the next town over (Layton for someone in
  // Clearfield), and 100 meters still doesn't point to a house.
  const name = await townAt(round(exactLat, 3), round(exactLon, 3)).catch(() => null);
  savedDeviceLocation = {
    latitude,
    longitude,
    label: name || 'your location',
    isDevice: true,
  };
  return savedDeviceLocation;
}

// The town at a point, from OpenStreetMap's Nominatim, like "Clearfield, Utah".
async function townAt(latitude, longitude) {
  const data = await fetchJson(
    'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=en' +
      `&lat=${latitude}&lon=${longitude}`
  );
  const a = data.address || {};
  // Only a real town name; a county isn't a place anyone says they live in.
  const town = a.city || a.town || a.village || a.hamlet || a.municipality;
  return town ? placeLabel(town, a.state, a.country_code, a.country) : null;
}

function usesFahrenheit() {
  return /^en-(US|LR)$|^my\b/i.test(navigator.language || '');
}

// A plain weather question the page can answer by itself, without the model:
// "What's the weather today?", "weather in Ogden tomorrow", "forecast for
// Saturday". Only questions made of these words (plus the place) qualify, so
// "this weekend", "tonight" or "How does weather affect mood?" go to the model.
const PLAIN_WEATHER_WORDS = new RegExp(
  `\\b(whats|what|hows|how|is|it|the|weather|forecast|temperature|like|going|to|be|` +
    `today|tomorrow|now|right|currently|current|outside|here|tell|me|give|show|please|for|in|at|on|` +
    // "where I am", "near me", "in my area", "around here", "local"
    `where|i|im|am|my|area|location|near|around|local|by|this|weekend|over|` +
    `${WEEKDAYS.slice(1, -1)})\\b`,
  'gi'
);

export function isSimpleWeatherQuestion(question) {
  if (question.length > 120 || !/\b(weather|forecast|temperature)\b/i.test(question)) return false;
  const place = placeFromQuestion(question);
  const rest = (place ? question.replace(place, ' ') : question)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(PLAIN_WEATHER_WORDS, ' ')
    .replace(/[\s?.!,'’]/g, '');
  return rest === '';
}

// "an 8%", "an 11%", "an 18%", "an 80%", but "a 7%": numbers said with a
// vowel sound first.
export function aOrAn(number) {
  const n = Math.round(Math.abs(Number(number)));
  return /^(8|11|18)$|^8\d$|^8\d\d$|^1[18]\d\d\d$/.test(String(n)) ? 'an' : 'a';
}

const dayOfWeek = (date) => new Date(`${date}T12:00`).getDay();

// The forecast days for "this weekend": the coming Saturday and Sunday, or
// just today when it's Sunday.
function weekendDays(dates) {
  const saturday = dates.findIndex((date) => dayOfWeek(date) === 6);
  if (dayOfWeek(dates[0]) === 0) return [0];
  return saturday >= 0 ? [saturday, saturday + 1].filter((i) => i < dates.length) : [];
}

// Which forecast day the question is about: 0 today, 1 tomorrow, or a weekday.
function dayAsked(question, dates) {
  if (/\btomorrow\b/i.test(question)) return 1;
  // "on Christmas Day", when it's within the week of forecast.
  const holiday = holidayIn(question);
  if (holiday) {
    const index = dates.indexOf(holiday);
    if (index >= 0) return index;
  }
  const named = question.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
  if (named) {
    const index = dates.findIndex(
      (date) =>
        new Date(`${date}T12:00`).toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase() ===
        named[1].toLowerCase()
    );
    if (index >= 0) return index;
  }
  return 0;
}

async function weatherFact(question) {
  const place = placeFromQuestion(question);
  const location = place ? await geocode(place) : await deviceLocation();
  if (!location) {
    return {
      fact: place
        ? `Weather lookup: the forecast service couldn't match "${place}" to a place. ` +
          "Tell the user you couldn't get the forecast for it and ask them to try the city's name, " +
          "like \"Salt Lake City, Utah\". The place may well exist, so never say it doesn't. Don't guess the weather."
        : 'Weather lookup: the location is unknown because the browser did not share it. ' +
          'Ask the user which city they mean. Don\'t guess the weather.',
      answer: place
        ? `I couldn't find "${place}". Try the city's full name, like "weather in Salt Lake City, Utah".`
        : 'I couldn\'t get your location. Try asking with a city, like "weather in Ogden, Utah".',
    };
  }
  const fahrenheit = usesFahrenheit();
  const unit = fahrenheit ? '°F' : '°C';
  const wind = fahrenheit ? 'mph' : 'km/h';
  const url =
    'https://api.open-meteo.com/v1/forecast?timezone=auto&forecast_days=7' +
    `&latitude=${location.latitude}&longitude=${location.longitude}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,cloud_cover_mean' +
    // Asks for a week, so "on Saturday" has a day to answer from.
    (fahrenheit ? '&temperature_unit=fahrenheit&wind_speed_unit=mph' : '');
  const data = await fetchJson(url);
  if (data.error) throw new Error(data.reason || 'weather lookup failed');
  const c = data.current;
  const d = data.daily;
  const round = (n) => Math.round(n);
  // A day's weather code is the worst weather expected in any hour of it, so
  // a day with drizzle in two hours and an 8% chance of rain or snow gets the
  // code for drizzle. The words for a day go by its chance instead: under 30%
  // the sky (from the day's average cloud cover), 30 to 59% "a chance of"
  // the rain or snow, and from 60% the rain or snow itself.
  const chanceOf = (i) => d.precipitation_probability_max[i] ?? 0;
  const dayLook = (i) => {
    const code = d.weather_code[i];
    const kind = WEATHER_CODES[code] || 'mixed weather';
    if (STEADY_CODES.has(code)) return kind;
    if (code === 45 || code === 48) return `${kind} at times`;
    const chance = chanceOf(i);
    if (chance >= 60) return `${kind} at times`;
    if (chance >= 30) return `a chance of ${kind}`;
    const cloud = d.cloud_cover_mean ? d.cloud_cover_mean[i] : null;
    if (cloud == null) return 'mostly dry';
    return cloud < 20 ? 'clear' : cloud < 40 ? 'mostly clear' : cloud < 70 ? 'partly cloudy' : cloud < 90 ? 'mostly cloudy' : 'cloudy';
  };
  const days = d.time.map((day, i) => {
    const name = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(`${day}T12:00`).toLocaleDateString('en-US', { weekday: 'long' });
    return (
      `${name}: ${dayLook(i)}, ` +
      `high ${round(d.temperature_2m_max[i])}${unit}, low ${round(d.temperature_2m_min[i])}${unit}, ` +
      `${d.precipitation_probability_max[i] ?? 0}% chance of rain or snow`
    );
  });
  const where = location.isDevice
    ? `${location.label} (the user's current location, from their device)`
    : location.label;

  // The answer the page gives by itself for a plain weather question.
  const dayName = (i) =>
    i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(`${d.time[i]}T12:00`).toLocaleDateString('en-US', { weekday: 'long' });
  const dayLine = (i) => {
    const look = dayLook(i);
    return (
      `${look[0].toUpperCase()}${look.slice(1)}, with a high of ${round(d.temperature_2m_max[i])}${unit} ` +
      `and a low of ${round(d.temperature_2m_min[i])}${unit}, and ${aOrAn(chanceOf(i))} ` +
      `${chanceOf(i)}% chance of rain or snow.`
    );
  };
  const inPlace = location.label === 'your location' ? 'where you are' : `in ${location.label}`;
  // "it's clear and 18°F", or "there's light snow and it's 30°F".
  const NOW_WORDS = { 0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'foggy', 48: 'foggy' };
  const temp = `${round(c.temperature_2m)}${unit} (feels like ${round(c.apparent_temperature)}${unit})`;
  const nowLine =
    c.weather_code in NOW_WORDS
      ? `it's ${NOW_WORDS[c.weather_code]} and ${temp}`
      : `there's ${WEATHER_CODES[c.weather_code] || 'mixed weather'} and it's ${temp}`;
  const weekend = /\bweekend\b/i.test(question) ? weekendDays(d.time) : [];
  const asked = dayAsked(question, d.time);
  let quick;
  if (weekend.length) {
    quick =
      `**This weekend ${inPlace}:**\n\n` +
      weekend.map((i) => `- **${dayName(i)}:** ${dayLine(i)}`).join('\n') +
      `\n\nRight now ${nowLine}.`;
  } else {
    quick =
      asked === 0
        ? `Right now ${inPlace} ${nowLine}.\n\n**Today:** ${dayLine(0)}`
        : `**${dayName(asked)} ${inPlace}:** ${dayLine(asked)}\n\nRight now ${nowLine}.`;
  }

  // Only today and the next two days go to the model, to keep its reading short.
  const shownDays = days.slice(0, 3);
  for (const i of [asked, ...weekend]) if (i > 2 && !shownDays.includes(days[i])) shownDays.push(days[i]);
  return {
    quick: isSimpleWeatherQuestion(question) ? quick : null,
    answer: quick,
    fact:
      `Weather for ${where} from Open-Meteo. ` +
      `Right now: ${WEATHER_CODES[c.weather_code] || 'mixed weather'}, ` +
      `${round(c.temperature_2m)}${unit} (feels like ${round(c.apparent_temperature)}${unit}), ` +
      `humidity ${c.relative_humidity_2m}%, wind ${round(c.wind_speed_10m)} ${wind}. ` +
      `Forecast: ${shownDays.join('. ')}. ` +
      'Say which place this weather is for, and keep "right now" apart from the day\'s forecast.',
    source: {
      kind: location.label === 'your location' ? 'Weather for your location' : `Weather for ${location.label}`,
      label: 'Open-Meteo',
      url: 'https://open-meteo.com/',
    },
  };
}

// ---------- Sunrise and sunset ----------

export function isSunQuestion(question) {
  return /\b(sunrise|sunset|sun\s*(rise|set|come up|comes up|go down|goes down|rises|sets))\b/i.test(question);
}

const PLAIN_SUN_WORDS = new RegExp(
  `\\b(whats|what|when|time|is|does|do|will|the|sun|sunrise|sunset|rise|set|rises|sets|come|comes|up|go|goes|down|` +
    `today|tonight|tomorrow|this|morning|evening|and|here|where|i|im|am|my|area|near|me|local|in|at|for|on|please|` +
    `${WEEKDAYS.slice(1, -1)})\\b`,
  'gi'
);

function isSimpleSunQuestion(question) {
  if (question.length > 100) return false;
  const place = placeFromQuestion(question);
  return (
    (place ? question.replace(place, ' ') : question)
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(PLAIN_SUN_WORDS, ' ')
      .replace(/[\s?.!,]/g, '') === ''
  );
}

// "2026-12-23T17:07" at the place itself -> "5:07 PM" (or "17:07").
function clockTime(localTime) {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(
    new Date(`${localTime}:00Z`)
  );
}

async function sunFact(question) {
  const place = placeFromQuestion(question);
  const location = place ? await geocode(place) : await deviceLocation();
  const noPlace = place
    ? `I couldn't find "${place}". Try the city's full name, like "When is sunset in Salt Lake City, Utah?"`
    : 'I couldn\'t get your location. Try asking with a city, like "When is sunset in Ogden, Utah?"';
  if (!location) {
    return {
      fact: place
        ? `Sun times lookup: "${place}" couldn't be matched to a place. Ask the user for the city's name. Don't guess the times.`
        : "Sun times lookup: the browser didn't share the location. Ask the user which city they mean. Don't guess the times.",
      // Answered right away, so nobody waits on the model just to be asked for a city.
      quick: isSimpleSunQuestion(question) ? noPlace : null,
      answer: noPlace,
    };
  }
  const data = await fetchJson(
    'https://api.open-meteo.com/v1/forecast?timezone=auto&forecast_days=7&daily=sunrise,sunset' +
      `&latitude=${location.latitude}&longitude=${location.longitude}`
  );
  if (data.error) throw new Error(data.reason || 'sun times lookup failed');
  const d = data.daily;
  const i = dayAsked(question, d.time);
  const when =
    i === 0 ? 'today' : i === 1 ? 'tomorrow' : `on ${new Date(`${d.time[i]}T12:00`).toLocaleDateString('en-US', { weekday: 'long' })}`;
  const inPlace = location.label === 'your location' ? 'where you are' : `in ${location.label}`;
  const rise = clockTime(d.sunrise[i]);
  const set = clockTime(d.sunset[i]);
  const wantsRise = /\b(sunrise|sun\s*(rise|rises|come up|comes up))\b/i.test(question);
  const wantsSet = /\b(sunset|sun\s*(set|sets|go down|goes down))\b/i.test(question);
  let quick;
  if (wantsRise && !wantsSet) quick = `Sunrise ${inPlace} is at **${rise}** ${when}. Sunset is at ${set}.`;
  else if (wantsSet && !wantsRise) quick = `Sunset ${inPlace} is at **${set}** ${when}. Sunrise is at ${rise}.`;
  else quick = `${when[0].toUpperCase()}${when.slice(1)} ${inPlace}, sunrise is at **${rise}** and sunset is at **${set}**.`;
  return {
    quick: isSimpleSunQuestion(question) ? quick : null,
    answer: quick,
    fact: `Sun times for ${location.label} from Open-Meteo, in local time: sunrise ${rise}, sunset ${set} ${when}.`,
    source: {
      kind: location.label === 'your location' ? 'Sun times for your location' : `Sun times for ${location.label}`,
      label: 'Open-Meteo',
      url: 'https://open-meteo.com/',
    },
  };
}

// ---------- Holidays ----------

// The nth weekday (0 Sunday) of a month (0 January); n = -1 is the last one.
function nthWeekday(year, month, weekday, n) {
  if (n < 0) {
    const last = new Date(year, month + 1, 0);
    return new Date(year, month, last.getDate() - ((last.getDay() - weekday + 7) % 7));
  }
  const first = new Date(year, month, 1);
  return new Date(year, month, 1 + ((weekday - first.getDay() + 7) % 7) + (n - 1) * 7);
}

// Easter Sunday (Western churches), by the anonymous Gregorian method.
function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

const ORDINALS = ['', 'first', 'second', 'third', 'fourth'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const fixed = (month, day) => ({ date: (year) => new Date(year, month, day), rule: `${MONTH_NAMES[month]} ${day}` });
const nth = (month, weekday, n) => ({
  date: (year) => nthWeekday(year, month, weekday, n),
  rule: `${n < 0 ? 'last' : ORDINALS[n]} ${DAY_NAMES[weekday]} of ${MONTH_NAMES[month]}`,
});

// US holidays and widely kept days. Longer names first, so "Christmas Eve"
// isn't read as Christmas.
const HOLIDAYS = [
  { name: "New Year's Eve", match: /new\s*years?\s*eve/, ...fixed(11, 31) },
  { name: "New Year's Day", match: /new\s*years?(\s*day)?/, ...fixed(0, 1) },
  { name: 'Martin Luther King Jr. Day', match: /(martin luther king|mlk)(\s*jr\.?)?(\s*day)?/, ...nth(0, 1, 3) },
  { name: "Valentine's Day", match: /valentines?(\s*day)?/, ...fixed(1, 14) },
  { name: "Presidents' Day", match: /presidents?\s*day/, ...nth(1, 1, 3) },
  { name: "St. Patrick's Day", match: /(st\.?|saint)\s*patricks?(\s*day)?/, ...fixed(2, 17) },
  { name: 'Good Friday', match: /good\s*friday/, date: (y) => new Date(y, easter(y).getMonth(), easter(y).getDate() - 2), rule: 'the Friday before Easter' },
  { name: 'Easter', match: /easter(\s*sunday)?/, date: easter, rule: 'the first Sunday after the first full moon on or after March 21' },
  { name: "Mother's Day", match: /mothers?\s*day/, ...nth(4, 0, 2) },
  { name: 'Memorial Day', match: /memorial\s*day/, ...nth(4, 1, -1) },
  { name: "Father's Day", match: /fathers?\s*day/, ...nth(5, 0, 3) },
  { name: 'Juneteenth', match: /juneteenth/, ...fixed(5, 19) },
  { name: 'Independence Day', match: /independence\s*day|(fourth|4th)\s*of\s*july/, ...fixed(6, 4) },
  { name: 'Pioneer Day', match: /pioneer\s*day/, ...fixed(6, 24) },
  { name: 'Labor Day', match: /labou?r\s*day/, ...nth(8, 1, 1) },
  { name: "Columbus Day and Indigenous Peoples' Day", match: /columbus\s*day|indigenous\s*peoples?\s*day/, ...nth(9, 1, 2) },
  { name: 'Halloween', match: /halloween/, ...fixed(9, 31) },
  { name: 'Veterans Day', match: /veterans?\s*day/, ...fixed(10, 11) },
  { name: 'Thanksgiving', match: /thanksgiving(\s*day)?/, ...nth(10, 4, 4) },
  { name: 'Christmas Eve', match: /christmas\s*eve|xmas\s*eve/, ...fixed(11, 24) },
  { name: 'Christmas', match: /christmas(\s*day)?|xmas/, ...fixed(11, 25) },
];

// The date of the next holiday named in the text, as "2026-12-25", or null.
function holidayIn(text) {
  const q = text.toLowerCase().replace(/['’]/g, '');
  const holiday = HOLIDAYS.find((h) => new RegExp(`\\b(?:${h.match.source})\\b`).test(q));
  if (!holiday) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let date = holiday.date(today.getFullYear());
  if (date < today) date = holiday.date(today.getFullYear() + 1);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const PLAIN_HOLIDAY_WORDS =
  /\b(when|whens|is|was|what|whats|day|date|does|do|fall|falls|land|lands|on|this|next|last|year|years|the|how|many|days|until|till|til|left|to|before|it|in|for|of|and|away|far|us|please|tell|me|20\d\d)\b/gi;

export function holidayAnswer(question, now = new Date()) {
  const q = question.toLowerCase().replace(/['’]/g, '');
  const holiday = HOLIDAYS.find((h) => new RegExp(`\\b(?:${h.match.source})\\b`).test(q));
  if (!holiday) return null;
  const rest = q
    .replace(new RegExp(holiday.match.source, 'g'), ' ')
    .replace(PLAIN_HOLIDAY_WORDS, ' ')
    .replace(/[\s?.!,]/g, '');
  // Only "when is it" questions, or the name alone ("thanksgiving", "easter
  // 2027"); "What do people eat at Thanksgiving?" goes on.
  const nameOnly = rest === '' && question.length <= 40;
  if (!nameOnly && !/\b(when|whens|what day|what date|which day|how many days|how long|how far|days until|days till|days left)\b/.test(q)) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const named = q.match(/\b(20\d\d)\b/);
  let year = named ? Number(named[1]) : today.getFullYear();
  if (!named && /\bnext year\b/.test(q)) year += 1;
  if (!named && /\blast year\b/.test(q)) year -= 1;
  let date = holiday.date(year);
  if (!named && !/\b(next|last|this) year\b/.test(q) && date < today) {
    year += 1;
    date = holiday.date(year);
  }
  const days = Math.round((date - today) / 86400000);
  const shown = date.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  let text;
  if (days === 0) text = `${holiday.name} is today, ${shown}.`;
  else if (days < 0) text = `${holiday.name} was on **${shown}**.`;
  else text = `${holiday.name} is on **${shown}**, ${days === 1 ? 'tomorrow' : `${days} days from now`}.`;
  return {
    quick: rest === '' && question.length <= 80 ? text : null,
    fact: `Holiday: ${text.replace(/\*\*/g, '')} It falls on ${holiday.rule}.`,
    calculation: `${holiday.name} ${year} = ${holiday.rule}`,
  };
}

// ---------- Currency ----------

// Names people use for each currency, longest first when matched. Rates come
// from Frankfurter, a free service that republishes the European Central
// Bank's daily reference rates; these are the currencies it covers.
const CURRENCY_NAMES = {
  USD: ['us dollars?', 'u\\.s\\. dollars?', 'american dollars?', 'dollars?', 'bucks', 'usd', '\\$'],
  EUR: ['euros?', 'eur', '€'],
  GBP: ['british pounds?', 'pounds? sterling', 'pounds?', 'quid', 'gbp', '£'],
  JPY: ['japanese yen', 'yen', 'jpy', '¥'],
  CAD: ['canadian dollars?', 'cad'],
  AUD: ['australian dollars?', 'aud'],
  NZD: ['new zealand dollars?', 'nzd'],
  HKD: ['hong kong dollars?', 'hkd'],
  SGD: ['singapore dollars?', 'sgd'],
  MXN: ['mexican pesos?', 'pesos?', 'mxn'],
  PHP: ['philippine pesos?', 'php'],
  CNY: ['chinese yuan', 'yuan', 'renminbi', 'rmb', 'cny'],
  INR: ['indian rupees?', 'rupees?', 'inr'],
  IDR: ['indonesian rupiah', 'rupiah', 'idr'],
  CHF: ['swiss francs?', 'francs?', 'chf'],
  KRW: ['south korean won', 'korean won', 'krw'],
  BRL: ['brazilian reais', 'brazilian real', 'reais', 'brl'],
  SEK: ['swedish kronor', 'swedish krona', 'sek'],
  NOK: ['norwegian kroner', 'norwegian krone', 'nok'],
  DKK: ['danish kroner', 'danish krone', 'dkk'],
  ISK: ['icelandic kronur', 'icelandic krona', 'isk'],
  PLN: ['polish zloty', 'zloty', 'pln'],
  CZK: ['czech koruna', 'czk'],
  HUF: ['hungarian forint', 'forint', 'huf'],
  RON: ['romanian leu', 'ron'],
  BGN: ['bulgarian lev', 'bgn'],
  TRY: ['turkish lira', 'lira', 'try'],
  ILS: ['israeli shekels?', 'shekels?', 'ils'],
  ZAR: ['south african rand', 'rand', 'zar'],
  THB: ['thai baht', 'baht', 'thb'],
  MYR: ['malaysian ringgit', 'ringgit', 'myr'],
};
const CURRENCY_PATTERN = Object.entries(CURRENCY_NAMES)
  .flatMap(([code, names]) => names.map((name) => ({ code, name })))
  .sort((a, b) => b.name.length - a.name.length);
const CURRENCY_REGEX = new RegExp(
  CURRENCY_PATTERN.map(({ name }) => (/^\\/.test(name) || /^[^a-z]/.test(name) ? `(${name})` : `\\b(${name})\\b`)).join('|'),
  'gi'
);

// "Convert 100 dollars to euros" -> { amount: 100, from: 'USD', to: 'EUR' }
export function currencyQuestion(question) {
  if (!/\b(to|in|into|as|convert|worth|exchange|rate)\b/i.test(question)) return null;
  const found = [];
  const mentions = [];
  for (const match of question.matchAll(CURRENCY_REGEX)) {
    const index = match.slice(1).findIndex(Boolean);
    const { code } = CURRENCY_PATTERN[index];
    // "try" is also a word; only count it in capitals, as the code.
    if (code === 'TRY' && match[0] === 'try') continue;
    mentions.push({ code, start: match.index, end: match.index + match[0].length });
    if (!found.includes(code)) found.push(code);
  }
  if (found.length !== 2) return null;
  const number = question.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|million)?\b/i);
  let amount = number ? Number(number[1].replace(/,/g, '')) : 1;
  if (number && number[2]) amount *= /m/i.test(number[2]) ? 1e6 : 1e3;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  // The amount's own currency is the one written right next to it: "100
  // dollars" or "$100". "How many euros is 100 dollars?" converts dollars.
  let from = found[0];
  if (number) {
    const numStart = number.index;
    const numEnd = number.index + number[0].length;
    const next = mentions.find((m) => m.start >= numEnd && /^\s*$/.test(question.slice(numEnd, m.start)));
    const before = mentions.find((m) => m.end <= numStart && /^\s*$/.test(question.slice(m.end, numStart)));
    if (next || before) from = (next || before).code;
  }
  return { amount, from, to: found.find((code) => code !== from) };
}

function money(value, code) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(value);
}

async function currencyFact(question, asked) {
  const { amount, from, to } = asked;
  const data = await fetchJson(`https://api.frankfurter.dev/v1/latest?base=${from}&symbols=${to}`);
  const rate = data && data.rates && data.rates[to];
  if (!rate) throw new Error('no exchange rate');
  const result = amount * rate;
  const day = new Date(`${data.date}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const line = `${money(amount, from)} is **${money(result, to)}**.`;
  const plain = question.length <= 80 && !/\b(why|should|will|history|trend|forecast|predict|best|cheapest|fee|fees|bank)\b/i.test(question);
  return {
    quick: plain ? `${line}\n\nThat's at the European Central Bank's rate from ${day}: 1 ${from} = ${rate} ${to}.` : null,
    answer: `${line}\n\nThat's at the European Central Bank's rate from ${day}: 1 ${from} = ${rate} ${to}.`,
    fact: `Exchange rate from the European Central Bank (${data.date}): 1 ${from} = ${rate} ${to}, so ${money(amount, from)} = ${money(result, to)}. Banks and card companies usually charge a little more.`,
    calculation: `${money(amount, from)} × ${rate} = ${money(result, to)}`,
    source: { kind: 'Exchange rate', label: 'Frankfurter (European Central Bank)', url: 'https://frankfurter.dev/' },
  };
}

// ---------- Word meanings ----------

export function wordFromQuestion(question) {
  const q = question.trim().replace(/[?.!]+$/, '');
  const patterns = [
    /^what does (?:the word )?["“']?([a-z][a-z' -]{0,30}?)["”']? mean$/i,
    /^what is the (?:meaning|definition) of (?:the word )?["“']?([a-z][a-z' -]{0,30}?)["”']?$/i,
    /^(?:define|meaning of|definition of) (?:the word )?["“']?([a-z][a-z' -]{0,30}?)["”']?$/i,
    /^what is (?:a|an) ["“']([a-z][a-z' -]{0,30}?)["”']$/i,
    // "ephemeral meaning", "whats ephemeral mean", "what does ephemeral means"
    /^["“']?([a-z][a-z'-]{0,30})["”']? (?:meaning|definition|means|defined)$/i,
    /^(?:what'?s|what is|what does) (?:the word )?["“']?([a-z][a-z'-]{0,30})["”']? means?$/i,
  ];
  for (const pattern of patterns) {
    const match = q.match(pattern);
    if (match) return match[1].trim().toLowerCase();
  }
  return null;
}

// "**phantasmic**" and a line for each meaning: "- *adjective:* Like a phantasm..."
function definitionAnswer(word, lines) {
  const items = lines.slice(0, 3).map((line) => {
    const [, part, text] = line.match(/^\((.+?)\) (.*)$/) || [null, '', line];
    const sentence = text.charAt(0).toUpperCase() + text.slice(1);
    return part ? `- *${part}:* ${sentence}` : `- ${sentence}`;
  });
  return `**${word}**\n${items.join('\n')}`;
}

function stripHtml(html) {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Wiktionary has many rarer words that the Free Dictionary API lacks, such as
// "phantasmic".
async function wiktionaryFact(word) {
  let data;
  try {
    data = await fetchJson(
      `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`
    );
  } catch (err) {
    if (/HTTP 404/.test(String(err))) return null;
    throw err;
  }
  const lines = [];
  for (const entry of data.en || []) {
    for (const def of (entry.definitions || []).slice(0, 2)) {
      const text = stripHtml(def.definition || '');
      if (text) lines.push(`(${entry.partOfSpeech.toLowerCase()}) ${text}`);
      if (lines.length >= 4) break;
    }
    if (lines.length >= 4) break;
  }
  if (!lines.length) return null;
  return {
    fact: `Dictionary meanings of "${word}" from Wiktionary: ${lines.join(' ')}`,
    quick: definitionAnswer(word, lines),
    source: {
      kind: 'Definition',
      label: `Wiktionary: ${word}`,
      url: `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`,
    },
  };
}

async function dictionaryFact(word) {
  const found = (await freeDictionaryFact(word).catch(() => null)) || (await wiktionaryFact(word));
  if (found) return found;
  return {
    fact:
      `Dictionary lookup: "${word}" wasn't found in the Free Dictionary or Wiktionary. ` +
      "Say you couldn't find it in a dictionary. If you explain it anyway, say it's your best " +
      'guess from similar words, and check the spelling with the user.',
  };
}

async function freeDictionaryFact(word) {
  let data;
  try {
    data = await fetchJson(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`
    );
  } catch (err) {
    // The service answers 404 for words it doesn't have.
    if (/HTTP 404/.test(String(err))) return null;
    throw err;
  }
  const lines = [];
  for (const entry of data) {
    for (const meaning of entry.meanings || []) {
      for (const def of (meaning.definitions || []).slice(0, 2)) {
        lines.push(`(${meaning.partOfSpeech}) ${def.definition}`);
        if (lines.length >= 4) break;
      }
      if (lines.length >= 4) break;
    }
    if (lines.length >= 4) break;
  }
  if (!lines.length) return null;
  return {
    fact: `Dictionary meanings of "${word}": ${lines.join(' ')}`,
    quick: definitionAnswer(word, lines),
    source: {
      kind: 'Definition',
      label: `Wiktionary: ${word}`,
      url: `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`,
    },
  };
}

// ---------- Wikipedia ----------

const NOT_FACTUAL =
  /\b(you|your|yourself|i|i'm|me|my|mine|we|our|us)\b|\b(write|draft|compose|rewrite|code|program|script|function|debug|poem|story|essay|email|letter|joke|translate|summari[sz]e|list some|ideas|recipe|plan)\b/i;

// "usa", "U.S." and "us civil war" all mean the United States. Done before
// the "us" check below, which is otherwise about the person asking.
function namesUnitedStates(text) {
  return text
    .replace(/\b(?:u\.s\.a\.?|u\.s\.(?=\s|$)|usa)(?=\s|$|[,?!])/gi, 'United States')
    .replace(/\bus(?=\s+(?!and\b|to\b|a\b|an\b|the\b|about\b|with\b|why\b|how\b|what\b|if\b)[a-z])/gi, (m, offset, whole) =>
      // "tell us about" stays; "us civil war" or "US history" is the country.
      /\b(tell|give|show|help|let)\s+$/i.test(whole.slice(0, offset)) ? m : 'United States'
    );
}

// Words that say what kind of answer is wanted, not what it's about:
// "civil war core problem" is looked up as "civil war".
const ANSWER_WORDS =
  /\s+(?:(?:the\s+)?(?:core|main|key|biggest|underlying|root|real|basic)\s+)?(?:problems?|issues?|causes?|reasons?|effects?|impacts?|consequences?|significance|importance|history|summary|overview|basics|meaning|purpose|results?|outcomes?|in (?:simple|plain) (?:terms|english|words)|simply|briefly|in detail)$/i;

// The same words when they come first: "Core problem for the usa civil war",
// "What was the main cause of the civil war?"
const ANSWER_WORDS_FIRST =
  /^(?:(?:what|which)\s+(?:is|was|are|were)\s+|what's\s+)?(?:the\s+)?(?:(?:core|main|key|biggest|underlying|root|real|basic|primary|major|central)\s+)?(?:problems?|issues?|causes?|reasons?|effects?|impacts?|consequences?|significance|importance|history|summary|overview|results?|outcomes?|purpose)\s+(?:of|for|behind|in|with|from|that (?:caused|started|led to))\s+(?:the\s+)?(.+)$/i;

// "Why did the US civil war start?" is about the war. "Why did Rome fall?"
// is about the fall of Rome.
const WHY_EVENT =
  /^(?:why|how)\s+did\s+(?:the\s+)?(.+?)\s+(start|begin|happen|occur|break out|end|fall|collapse)$/i;

function trimAnswerWords(subject) {
  for (let i = 0; i < 3 && ANSWER_WORDS.test(subject); i++) subject = subject.replace(ANSWER_WORDS, '');
  return subject.trim();
}

// The subject to look up, or null when the question isn't a factual one.
export function wikiSubject(question) {
  let q = namesUnitedStates(question.trim().replace(/[?.!]+$/, ''));
  // "Tell me about X" asks for facts even though it says "me".
  const tell = q.match(/^(?:please\s+|can you\s+)?(?:tell me about|explain|describe)\s+(?:the\s+)?(.+)$/i);
  if (tell) {
    if (NOT_FACTUAL.test(tell[1])) return null;
    const first = tell[1].match(ANSWER_WORDS_FIRST);
    const subject = trimAnswerWords(first ? first[1] : tell[1]);
    return subject.length >= 2 ? subject : null;
  }
  if (NOT_FACTUAL.test(q)) return null;
  const first = q.match(ANSWER_WORDS_FIRST);
  if (first) {
    const subject = trimAnswerWords(first[1]);
    return subject.length >= 2 ? subject : null;
  }
  const why = q.match(WHY_EVENT);
  if (why) return /^(fall|collapse)$/i.test(why[2]) ? `fall of ${why[1]}` : why[1];
  // "usa civil war core problem": a topic with no question word, followed by
  // what kind of answer is wanted.
  if (!/^(?:who|what|which|when|where|why|how)\b/i.test(q) && ANSWER_WORDS.test(q) && q.split(/\s+/).length <= 8) {
    const subject = trimAnswerWords(q);
    return subject.length >= 2 ? subject : null;
  }
  // The date and time come from the device, not Wikipedia.
  if (/^what (time|day|date|year|month) is it\b/i.test(q)) return null;
  const patterns = [
    // "What about Abraham Lincoln?" with nothing before it to follow up on.
    /^(?:what|how)\s+about\s+(?:the\s+)?([a-z].*)$/i,
    /^(?:who|what)\s+(?:is|was|are|were)\s+(?:the\s+)?(.+)$/i,
    /^(?:who|what)'s\s+(?:the\s+)?(.+)$/i,
    /^(?:where|when)\s+(?:is|was|are|were|did|does|do)\s+(?:the\s+)?(.+)$/i,
    /^how\s+(?:old|tall|big|long|far|many \w+|much \w+)\s+(?:is|was|are|were|does|did)\s+(?:the\s+)?(.+)$/i,
    // "How many people died in the civil war?", "how many people live in Utah"
    /^how\s+(?:many|much)\s+(?:\w+\s+){1,2}?(?:died|were killed|was killed|fought|served|lived|live|were|are)\s+(?:in|at|during|on|from)\s+(?:the\s+)?(.+)$/i,
    /^(?:who|what|which|when|where)\s+(.+)$/i,
  ];
  // "What about 20?" with nothing to follow up on isn't a topic.
  if (/^(?:what|how)\s+about\s+(?![a-z])/i.test(q)) return null;
  for (const pattern of patterns) {
    const match = q.match(pattern);
    if (match) {
      // "When did the Berlin Wall fall" -> "Berlin Wall fall"
      const subject = match[1].replace(/\s+(happen|start|begin|end|die|born|located|founded)$/i, '').trim();
      return subject.length >= 2 ? subject : null;
    }
  }
  return null;
}

// A name or topic alone, like "thomas edison" or "berlin wall": looked up only
// when an article has exactly that title. Greetings and thanks aren't topics.
const SMALL_TALK =
  /^(hi|hey|hello|yo|thanks|thank you|thanks a lot|ok|okay|yes|no|yeah|yep|nope|sure|cool|nice|great|good|awesome|bye|goodbye|good (morning|afternoon|evening|night|job)|never ?mind|sounds good|of course|no thanks|got it|lol|haha|test|testing|help|more|continue|go on|why|how)$/i;

export function bareTopic(question) {
  const q = question.trim().replace(/[?.!]+$/, '');
  const words = q.split(/\s+/);
  if (words.length < 2 || words.length > 5) return null;
  if (!/^[a-z][a-z.'’ -]*$/i.test(q) || SMALL_TALK.test(q) || NOT_FACTUAL.test(q)) return null;
  if (/^(?:who|what|which|when|where|why|how|is|are|was|were|do|does|did|can|could|will|would|should)\b/i.test(q)) return null;
  return q;
}

// "Who is Dallin H. Oaks?" or "What was the Berlin Wall?", with nothing more asked.
const PLAIN_FACT_QUESTION = /^(?:who|what)(?:\s+(?:is|was|are|were)|'s)\s+(?:the\s+|a\s+|an\s+)?([^?!,]+?)[?.!]*$/i;

// The article's first sentences, cut at a sentence end after about 300
// characters. A period after one capital letter ("Dallin H. Oaks") isn't one.
function summaryOf(extract, atLeast = 160, atMost = 600) {
  const text = extract.replace(/\s+/g, ' ').trim();
  const ends = [...text.matchAll(/(?<![A-Z]|\b[A-Z][a-z]|\b(?:St|Mt|Dr|Mr|Mrs|Ms|Jr|Sr|U\.S))[.!?](?=\s+[A-Z(]|$)/g)].map(
    (m) => m.index + 1
  );
  const cut = ends.find((end) => end >= atLeast) || ends[ends.length - 1] || text.length;
  return text.slice(0, Math.min(cut, atMost)).trim();
}

// Middle initials don't count, so "Edsger Dijkstra" is the article
// "Edsger W. Dijkstra".
const plainName = (name) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/(^| )[a-z](?= )/g, ' ').replace(/\s+/g, ' ').trim();
const sameName = (a, b) => plainName(a.replace(/\s*\(.*?\)\s*/g, ' ')) === plainName(b);

// Whether an article is about what was asked: every word of the subject
// that says which thing it is ("United States", "civil", "war") must be in
// the article's title or first sentences. Without this, "usa civil war"
// found the Nigerian Civil War. "American" counts for "United States".
const LOOKUP_STOPWORDS = new Set(
  'the a an of in on at to for and or is was are were who what when where which how why did does do its it his her their this that from by with as about'.split(' ')
);
const SAME_AS = { 'united states': ['united states', 'american', 'america', 'u.s.', 'us'] };

export function articleMatches(subject, title, extract) {
  const text = `${title} ${extract}`.toLowerCase();
  let rest = subject.toLowerCase();
  for (const [name, alikes] of Object.entries(SAME_AS)) {
    if (rest.includes(name)) {
      if (!alikes.some((alike) => new RegExp(`\\b${alike.replace(/\./g, '\\.')}`).test(text))) return false;
      rest = rest.replace(name, ' ');
    }
  }
  const words = rest.split(/[^a-z0-9']+/).filter((w) => w.length > 1 && !LOOKUP_STOPWORDS.has(w));
  // Plurals and "-'s" still count: "wars" matches "war". A longer subject
  // can miss a word or two ("who won the 2022 world cup").
  const found = words.filter((w) => text.includes(w.replace(/(?:'s|s)$/, ''))).length;
  return found >= (words.length <= 2 ? words.length : Math.ceil((words.length * 2) / 3));
}

// "Explain the civil war" or "Why did Rome fall?" needs more than a summary
// line, or the model fills the gaps from memory and can get them wrong.
const EXPLAIN_QUESTION = /^(?:please\s+|can you\s+)?(?:explain|describe|tell me about|why|how)\b|\b(cause|causes|caused|reason|reasons|problems?|issues?|history|significance|effects?|impacts?|consequences?|led to)\b/i;

const DETAIL_QUESTION =
  /^(?:how\s+(?:many|much|old|tall|big|long|far|deep|high|fast)|when|where|which|whose|did|does|do|is|are|was|were|can|could|will|would|has|have|had)\b/i;

// Words a sentence can use for what was asked: "died" is also "dead",
// "deaths", "killed" and "casualties".
const SAME_MEANING = [
  ['die', 'died', 'dead', 'death', 'deaths', 'killed', 'casualties', 'fatalities'],
  ['live', 'lived', 'lives', 'population', 'inhabitants', 'residents', 'people'],
  ['born', 'birth'],
  ['tall', 'height', 'high', 'elevation'],
  ['long', 'length'],
  ['big', 'area', 'size', 'large'],
  ['old', 'age', 'aged'],
  ['far', 'distance'],
  ['fought', 'served', 'soldiers', 'troops'],
  ['start', 'started', 'began', 'begin', 'beginning', 'broke'],
  ['end', 'ended', 'ending', 'surrendered'],
];
// "How many people died" asks about deaths, so "people" doesn't have to be there.
const DETAIL_STOPWORDS = new Set([
  ...LOOKUP_STOPWORDS,
  ...'many much people there were have had has can could will would get got total'.split(' '),
]);

// The article's sentence that answers a detail question, quoted, or null.
// "How many" questions need a number in the sentence.
function detailAnswer(page, subject, question) {
  const subjectWords = new Set(plainName(subject).split(' '));
  const asked = plainName(question)
    .split(' ')
    .filter((w) => w.length > 2 && !DETAIL_STOPWORDS.has(w) && !subjectWords.has(w) && w !== 'many' && w !== 'much');
  if (!asked.length) return null;
  const wanted = asked.map((w) => SAME_MEANING.find((group) => group.includes(w)) || [w]);
  // "How many" and "when" questions need a number (a count or a year) in the sentence.
  const needsNumber = /^(?:how\s+(?:many|much|old|tall|big|long|far|deep|high|fast)|when)\b/i.test(question.trim());
  const text = page.extract.replace(/\s+/g, ' ').trim();
  // Sentence ends, as in summaryOf: "U.S." or "Robert E. Lee" doesn't end one.
  const ends = [...text.matchAll(/(?<![A-Z]|\b[A-Z][a-z]|\b(?:St|Mt|Dr|Mr|Mrs|Ms|Jr|Sr|U\.S))[.!?](?=\s+[A-Z(]|$)/g)].map(
    (m) => m.index + 1
  );
  const sentences = ends.map((end, i) => text.slice(i ? ends[i - 1] : 0, end).trim());
  let best = null;
  let bestScore = 0;
  for (const sentence of sentences) {
    const lower = ` ${sentence.toLowerCase()} `;
    if (needsNumber && !/\d/.test(sentence)) continue;
    const score = wanted.filter((group) => group.some((w) => new RegExp(`\\b${w}`).test(lower))).length;
    if (score > bestScore) {
      best = sentence.trim();
      bestScore = score;
    }
  }
  // Every part of what was asked has to be in the sentence.
  if (!best || bestScore < wanted.length) return null;
  return `${best}\n\nThat's from Wikipedia's article on ${page.title}.`;
}

// Wikipedia's plain text drops a pronunciation and leaves its punctuation:
// "Alan Mathison Turing (; 23 June 1912 – 7 June 1954)". Brackets with words
// in them, like "[O.S. February 11, 1731]", stay as they are.
export function tidyExtract(text) {
  return text
    .replace(/\(\s*(?:[;,]\s*)+/g, '(')
    .replace(/(?:\s*[;,])+\s*\)/g, ')')
    .replace(/\s*\(\s*\)|\s*\[\s*\]/g, '')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/[ \t]+([,.;:])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ');
}

// In the US, "the civil war" is the American one; Wikipedia's best match for
// it is the article about civil wars in general.
const US_MEANING = { 'civil war': 'American Civil War', 'the civil war': 'American Civil War' };

async function wikipediaFact(subject, question = '', { exact = false } = {}) {
  subject = US_MEANING[subject.trim().toLowerCase()] || subject;
  const url =
    'https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*' +
    '&generator=search&gsrlimit=3&prop=extracts|info&inprop=url&exintro=1&explaintext=1' +
    // A question after one detail gets the article's whole opening, since a
    // number like how many died can be at its end.
    (DETAIL_QUESTION.test(question.trim()) ? '' : `&exsentences=${EXPLAIN_QUESTION.test(question) ? 8 : 3}`) +
    '&redirects=1&gsrsearch=' +
    encodeURIComponent(subject);
  const data = await fetchJson(url);
  const pages = ((data.query && data.query.pages) || []).sort((a, b) => a.index - b.index);
  for (const p of pages) if (p.extract) p.extract = tidyExtract(p.extract);
  // An article with exactly the name asked about comes first, so "abraham
  // lincoln" is the president and not "Abraham Lincoln: Vampire Hunter".
  pages.sort((a, b) => sameName(b.title, subject) - sameName(a.title, subject));
  const page = pages.find(
    (p) =>
      p.extract &&
      !/may (also )?refer to:?$/i.test(p.extract.trim()) &&
      (exact
        ? sameName(p.title, subject) || articleMatches(subject, p.title, '')
        : articleMatches(subject, p.title, p.extract))
  );
  if (!page) return null;
  if (exact) {
    return {
      fact: `Wikipedia article "${page.title}": ${page.extract.replace(/\s+/g, ' ').trim()}`,
      quick: summaryOf(page.extract),
      source: { kind: 'Facts', label: `Wikipedia: ${page.title}`, url: page.fullurl },
    };
  }
  return {
    // At most about 3,000 characters, so a long opening still leaves the model
    // room for the conversation and its answer.
    fact: `Wikipedia article "${page.title}": ${summaryOf(page.extract, 2400, 3000)}`,
    // Only when the article is plainly the one asked about.
    quick:
      PLAIN_FACT_QUESTION.test(question.trim()) &&
      sameName(page.title, question.trim().match(PLAIN_FACT_QUESTION)[1])
        ? summaryOf(page.extract)
        : null,
    // The article's own opening, for the small model, which tends to garble
    // what it reads: asked about the Civil War's cause, the 0.8B had the
    // Union fighting to keep slavery.
    // A question after one detail ("How many died in the Civil War?") gets the
    // article's sentence that says it, when one plainly does; otherwise it
    // goes to the model.
    answer: DETAIL_QUESTION.test(question.trim())
      ? detailAnswer(page, subject, question)
      : EXPLAIN_QUESTION.test(question)
        ? summaryOf(page.extract, 450, 1000)
        : summaryOf(page.extract),
    source: { kind: 'Facts', label: `Wikipedia: ${page.title}`, url: page.fullurl },
  };
}

// ---------- All together ----------

// Returns { facts: [strings for the model], sources: [{kind, label, url}],
// calculation: "15% × 90 = 13.5" or null, quickAnswer: text or null }.
// Questions where today's date matters. Without this check the model tends to
// mention the date in every answer.
const DATE_CUE =
  /\b(today|tonight|tomorrow|yesterday|date|day|days|week|weekend|month|year|years|time|now|current(ly)?|latest|recent(ly)?|this|next|last|age|old|born|ago|since|until|till|left|how long|when|birthday|christmas|holiday|season|president)\b/i;

// Words that can be in a calculation question without asking anything else.
const MATH_WORDS =
  /\b(what|whats|what's|is|calculate|compute|work out|how much|solve|equals?|a|an|the|tip|on|of|percent|plus|minus|times|divided|multiplied|by|over|squared|cubed|to|power|square|root|sqrt|please|x|dollars?|bucks)\b/gi;

export function isOnlyMath(question) {
  return (
    question
      .toLowerCase()
      .replace(/(\d)\s*x\s*(?=\d)/g, '$1 ')
      .replace(MATH_WORDS, ' ')
      .replace(/[\d\s.,$%+\-*/^()×÷=?!]/g, '') === ''
  );
}

export async function lookUp(question) {
  const facts = [];
  const sources = [];
  // A finished answer for a plain question, which the page shows without
  // waiting for the model.
  let quickAnswer = null;
  // A finished answer from the looked-up facts for any question about them,
  // which the page shows in place of the small model's answer.
  let readyAnswer = null;

  // Holiday dates are worked out here, from each holiday's rule.
  const holiday = holidayAnswer(question);
  if (holiday) {
    return {
      facts: [dateFact(), holiday.fact],
      sources: [],
      calculation: holiday.calculation,
      quickAnswer: holiday.quick,
      readyAnswer: holiday.fact.replace(/^Holiday: /, ''),
    };
  }

  // Date and time questions are answered from the device's clock.
  const clock = dateTimeAnswer(question);
  if (clock) {
    return { facts: [dateFact()], sources: [], calculation: null, quickAnswer: clock };
  }

  // Unit conversions are worked out here, like the calculator.
  const conversion = unitConversion(question);
  if (conversion) {
    const { value, result } = conversion;
    const from = unitName(conversion.from, value);
    const to = unitName(conversion.to, Number(roundNice(result).replace(/,/g, '')));
    const line = `${roundNice(value)} ${from} = ${roundNice(result)} ${to}`;
    return {
      facts: [`Unit conversion: ${line}`],
      sources: [],
      calculation: line,
      quickAnswer: `**${roundNice(result)} ${to}**`,
    };
  }

  const currency = currencyQuestion(question);
  if (currency) {
    try {
      const found = await currencyFact(question, currency);
      return {
        facts: [found.fact],
        sources: [found.source],
        calculation: found.calculation,
        quickAnswer: found.quick,
        readyAnswer: found.answer,
      };
    } catch (err) {
      console.warn('Exchange rate lookup failed', err);
      return {
        facts: ["Exchange rate lookup: the rate couldn't be loaded right now. Tell the user you can't get today's rate. Don't guess it."],
        sources: [],
        calculation: null,
        quickAnswer: null,
        readyAnswer: "I couldn't load today's exchange rate just now. Please ask again in a minute.",
      };
    }
  }

  const math = mathFact(question);
  if (math) facts.push(math);
  // The same sum, written for people, for the "Calculated" line under the answer.
  const calculation = math
    ? math
        .replace(/^Calculator: /, '')
        .replace(/\s*\*\s*/g, ' × ')
        .replace(/\s*\/\s*/g, ' ÷ ')
    : null;

  // A question that is only a calculation ("What is 15% of 90?") is answered
  // by the calculator alone.
  if (math && isOnlyMath(question)) {
    const result = math.split(' = ').pop();
    // Money gets cents: "$9.10", not "9.1".
    const value = Number(result.replace(/,/g, ''));
    const shown = /\$|\b(dollars?|bucks)\b/i.test(question) && Number.isFinite(value)
      ? `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : result;
    quickAnswer = `The answer is **${shown}**.`;
  }

  const jobs = [];
  const word = wordFromQuestion(question);
  if (word) {
    jobs.push(dictionaryFact(word));
  } else if (isSunQuestion(question)) {
    jobs.push(
      sunFact(question).catch((err) => {
        console.warn('Sun times lookup failed', err);
        return {
          fact: "Sun times lookup: the times couldn't be loaded right now. Tell the user. Don't guess them.",
          answer: "I couldn't load the sunrise and sunset times just now. Please ask again in a minute.",
        };
      })
    );
  } else if (isWeatherQuestion(question)) {
    // Without this, a failed lookup would leave the model to guess the weather.
    jobs.push(
      weatherFact(question).catch((err) => {
        console.warn('Weather lookup failed', err);
        return {
          fact: "Weather lookup: the forecast couldn't be loaded right now. Tell the user you can't get the weather at the moment. Don't guess it.",
          answer: "I couldn't load the forecast just now. Please ask again in a minute.",
        };
      })
    );
  } else if (!math) {
    const subject = wikiSubject(question);
    if (subject) {
      // With no article to go on, the model should say it isn't sure rather
      // than answer from memory as if it had checked.
      jobs.push(
        wikipediaFact(subject, question).then(
          (found) =>
            found || {
              fact:
                `Wikipedia lookup: no article matched "${subject}". Answer from what you know. ` +
                "If you're unsure of a specific name, number or date, say so for that detail only.",
            }
        )
      );
    } else if (bareTopic(question)) {
      // "usa civil war" is the American Civil War.
      jobs.push(wikipediaFact(namesUnitedStates(bareTopic(question)), question, { exact: true }));
    }
  }

  const results = await Promise.allSettled(jobs);
  for (const result of results) {
    if (result.status === 'fulfilled' && result.value) {
      facts.push(result.value.fact);
      if (result.value.source) sources.push(result.value.source);
      if (result.value.quick) quickAnswer = result.value.quick;
      if (result.value.answer) readyAnswer = result.value.answer;
    } else if (result.status === 'rejected') {
      console.warn('Lookup failed', result.reason);
    }
  }
  // Give the date when the question is about time, or when a looked-up fact
  // (like "is the current president") depends on today's date.
  if (DATE_CUE.test(question) || sources.length) facts.unshift(dateFact());
  return { facts, sources, calculation, quickAnswer, readyAnswer };
}

// ---------- Follow-up questions ----------

// "What about tomorrow?" after a weather question, or "what about yen?" after
// a currency one, written out in full so it gets the same lookup: "What's the
// weather tomorrow". Null when the question isn't such a follow-up.
const FOLLOW_UP = /^(?:(?:and|ok|okay|so|but)\s+)?(?:(?:what|how)\s+about|and)\s+(.+?)[?.!]*$/i;
const TIME_PHRASE = new RegExp(
  `^(?:(?:for|on)\\s+)?(?:today|tonight|now|right now|tomorrow(?:\\s+(?:morning|afternoon|evening|night))?|(?:this|the|next)\\s+weekend|(?:this|next)?\\s*${WEEKDAYS})$`,
  'i'
);
const TIME_IN_QUESTION = new RegExp(
  `\\s*\\b(?:(?:for|on)\\s+)?(?:today|tonight|right now|now|tomorrow(?:\\s+(?:morning|afternoon|evening|night))?|(?:this|the|next)\\s+weekend|(?:this|next)?\\s*${WEEKDAYS})\\b`,
  'gi'
);
const NOT_A_FOLLOW_UP = /^(you|yourself|me|us|it|that|this|them|him|her|then|now then)$/i;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tidy = (text) => text.replace(/\s+/g, ' ').trim();

export function followUpQuestion(question, previous) {
  if (!previous) return null;
  const match = question.trim().match(FOLLOW_UP);
  if (!match) return null;
  const more = match[1].trim();
  const prev = previous.trim().replace(/[?.!]+$/, '');
  if (!more) return null;

  // Weather and sun times: another day, or another place.
  if (isWeatherQuestion(prev) || isSunQuestion(prev)) {
    if (TIME_PHRASE.test(more)) return tidy(`${prev.replace(TIME_IN_QUESTION, '')} ${more}`);
    if (holidayIn(more)) return tidy(`${prev.replace(TIME_IN_QUESTION, '')} on ${more.replace(/^on\s+/i, '')}`);
    const place = more.replace(/^(?:in|for|at)\s+/i, '');
    if (placeFrom(place)) {
      const old = placeFromQuestion(prev);
      const base = old
        ? prev.replace(new RegExp(`\\s*\\b(?:in|for|at|near|around)?\\s*${escapeRegExp(old)}`, 'i'), '')
        : prev;
      return tidy(`${base} in ${place}`);
    }
    return null;
  }
  if (NOT_A_FOLLOW_UP.test(more)) return null;

  // Word meanings: another word.
  if (wordFromQuestion(prev)) {
    return /^[a-z][a-z'-]{0,30}$/i.test(more) ? `What does ${more} mean?` : null;
  }

  // Holidays: another holiday.
  if (holidayAnswer(prev)) {
    const other = more.toLowerCase().replace(/['’]/g, '');
    return HOLIDAYS.some((h) => new RegExp(`\\b(?:${h.match.source})\\b`).test(other)) ? `When is ${more}?` : null;
  }

  // Money: another amount ("50"), another currency ("yen"), or both.
  const money = currencyQuestion(prev);
  if (money) {
    const amount = more.match(/^\$?(\d[\d,]*(?:\.\d+)?)$/);
    if (amount) return `Convert ${amount[1]} ${money.from} to ${money.to}`;
    // "50 pounds": a new amount in its own currency, into the same one as before.
    if (/\d/.test(more)) return currencyQuestion(`${more} to ${money.to}`) ? `Convert ${more} to ${money.to}` : null;
    const target = more.replace(/^(?:in|to|into)\s+/i, '');
    const asTarget = currencyQuestion(`1 ${money.from} to ${target}`);
    return asTarget && asTarget.to !== money.from ? `Convert ${money.amount} ${money.from} to ${target}` : null;
  }

  // Units: another amount ("20"), or another amount and unit ("20 km").
  const unit = unitConversion(prev);
  if (unit) {
    if (/^-?\d[\d,]*(?:\.\d+)?$/.test(more)) return prev.replace(/-?\d[\d,]*(?:\.\d+)?/, more);
    if (unitConversion(more)) return more;
    const asked = `${more} to ${unit.to}`;
    return unitConversion(asked) ? asked : null;
  }

  // Math: a new sum, or a new number in the last one ("what about 20%").
  if (mathFact(prev)) {
    if (mathFact(more)) return more;
    const number = more.match(/^(-?\d[\d,]*(?:\.\d+)?)\s*(%|percent)?$/i);
    if (!number) return null;
    if (number[2] && /\d\s*(?:%|percent)/i.test(prev)) {
      return prev.replace(/-?\d[\d,]*(?:\.\d+)?(?=\s*(?:%|percent))/i, number[1]);
    }
    const numbers = [...prev.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)];
    const last = numbers[numbers.length - 1];
    return last ? prev.slice(0, last.index) + number[1] + prev.slice(last.index + last[0].length) : null;
  }

  // Wikipedia: another subject ("what about Abraham Lincoln").
  if (bareTopic(prev)) return more;
  const subject = wikiSubject(prev);
  if (subject) {
    const thing = more.replace(/^the\s+/i, '');
    const written = namesUnitedStates(prev);
    const at = written.toLowerCase().indexOf(subject.toLowerCase());
    if (at >= 0) return written.slice(0, at) + thing + written.slice(at + subject.length);
    return `What is ${thing}?`;
  }
  return null;
}

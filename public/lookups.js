// Facts the page looks up before the model answers. A small model answers from
// memory and fills gaps with guesses, so for the kinds of questions it gets
// wrong most, the page finds the facts itself and hands them to the model.
// Every service here is free, needs no key and allows requests from a browser.
//
// - Today's date and time: from the visitor's device, when the question needs it.
// - Math: worked out here, with no eval, when the question has a calculation.
// - Weather: Open-Meteo (open-meteo.com), for weather questions.
// - Word meanings: Free Dictionary API (dictionaryapi.dev), for "what does X mean".
// - Everything else factual: a short Wikipedia summary of the best match.

const LOOKUP_TIMEOUT_MS = 5000;
const LOCATION_TIMEOUT_MS = 10000;

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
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
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:%|percent)\s+of\s+/g, '$1%*');
  s = s.replace(/\bsquare root of\s+(\d+(?:\.\d+)?)/g, 'sqrt($1)');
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
const TIME_WORDS =
  /^(today|tonight|tomorrow|now|right now|this (morning|afternoon|evening|week|weekend)|next week|(the )?(morning|afternoon|evening|weekend|week)|fahrenheit|celsius)$/i;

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
  const match = question.match(/\b(?:in|for|at|near|around)\s+([a-z][\w .,'-]*)/i);
  if (!match) return null;
  // Stop at words about time, which come after the place.
  const place = match[1]
    .split(
      /\s+(?:today|tonight|tomorrow|now|right now|this|next|on|over|during|later|in the|at the)\b/i
    )[0]
    .replace(/^the\s+/i, '')
    .replace(/[\s,.]+$/, '')
    .trim();
  if (!place || TIME_WORDS.test(place) || /^(my|our|your|home|here|the moment)\b/i.test(place)) {
    return null;
  }
  return place;
}

async function geocode(place) {
  const [name, ...rest] = place.split(',').map((part) => part.trim()).filter(Boolean);
  const region = rest.join(' ').toLowerCase();
  const url =
    'https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&name=' +
    encodeURIComponent(name);
  const data = await fetchJson(url);
  const results = data.results || [];
  const match =
    (region &&
      results.find((r) =>
        [r.admin1, r.country, r.country_code, r.admin2]
          .filter(Boolean)
          .some((field) => field.toLowerCase().startsWith(region) || region.startsWith(field.toLowerCase()))
      )) ||
    results[0];
  if (!match) return null;
  const label = [match.name, match.admin1, match.country].filter(Boolean).join(', ');
  return { latitude: match.latitude, longitude: match.longitude, label };
}

function deviceLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          label: 'your location',
        }),
      () => resolve(null),
      { timeout: LOCATION_TIMEOUT_MS, maximumAge: 30 * 60 * 1000 }
    );
  });
}

function usesFahrenheit() {
  return /^en-(US|LR)$|^my\b/i.test(navigator.language || '');
}

async function weatherFact(question) {
  const place = placeFromQuestion(question);
  const location = place ? await geocode(place) : await deviceLocation();
  if (!location) {
    return {
      fact: place
        ? `Weather lookup: no place called "${place}" was found. Ask the user to check the name.`
        : 'Weather lookup: the location is unknown. Ask the user which city they mean.',
    };
  }
  const fahrenheit = usesFahrenheit();
  const unit = fahrenheit ? '°F' : '°C';
  const wind = fahrenheit ? 'mph' : 'km/h';
  const url =
    'https://api.open-meteo.com/v1/forecast?timezone=auto&forecast_days=3' +
    `&latitude=${location.latitude}&longitude=${location.longitude}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
    (fahrenheit ? '&temperature_unit=fahrenheit&wind_speed_unit=mph' : '');
  const data = await fetchJson(url);
  if (data.error) throw new Error(data.reason || 'weather lookup failed');
  const c = data.current;
  const d = data.daily;
  const round = (n) => Math.round(n);
  const days = d.time.map((day, i) => {
    const name = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(`${day}T12:00`).toLocaleDateString('en-US', { weekday: 'long' });
    return (
      `${name}: ${WEATHER_CODES[d.weather_code[i]] || 'mixed weather'}, ` +
      `high ${round(d.temperature_2m_max[i])}${unit}, low ${round(d.temperature_2m_min[i])}${unit}, ` +
      `${d.precipitation_probability_max[i] ?? 0}% chance of rain or snow`
    );
  });
  return {
    fact:
      `Weather for ${location.label} from Open-Meteo: right now ${WEATHER_CODES[c.weather_code] || 'mixed weather'}, ` +
      `${round(c.temperature_2m)}${unit} (feels like ${round(c.apparent_temperature)}${unit}), ` +
      `humidity ${c.relative_humidity_2m}%, wind ${round(c.wind_speed_10m)} ${wind}. ` +
      days.join('. ') +
      '.',
    source: { label: 'Open-Meteo', url: 'https://open-meteo.com/' },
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
  ];
  for (const pattern of patterns) {
    const match = q.match(pattern);
    if (match) return match[1].trim().toLowerCase();
  }
  return null;
}

async function dictionaryFact(word) {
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
    source: {
      label: `Wiktionary: ${word}`,
      url: `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`,
    },
  };
}

// ---------- Wikipedia ----------

const NOT_FACTUAL =
  /\b(you|your|yourself|i|i'm|me|my|mine|we|our|us)\b|\b(write|draft|compose|rewrite|code|program|script|function|debug|poem|story|essay|email|letter|joke|translate|summari[sz]e|list some|ideas|recipe|plan)\b/i;

// The subject to look up, or null when the question isn't a factual one.
export function wikiSubject(question) {
  const q = question.trim().replace(/[?.!]+$/, '');
  // "Tell me about X" asks for facts even though it says "me".
  const tell = q.match(/^(?:please\s+|can you\s+)?(?:tell me about|explain|describe)\s+(?:the\s+)?(.+)$/i);
  if (tell) return NOT_FACTUAL.test(tell[1]) ? null : tell[1];
  if (NOT_FACTUAL.test(q)) return null;
  // The date and time come from the device, not Wikipedia.
  if (/^what (time|day|date|year|month) is it\b/i.test(q)) return null;
  const patterns = [
    /^(?:who|what)\s+(?:is|was|are|were)\s+(?:the\s+)?(.+)$/i,
    /^(?:who|what)'s\s+(?:the\s+)?(.+)$/i,
    /^(?:where|when)\s+(?:is|was|are|were|did|does|do)\s+(?:the\s+)?(.+)$/i,
    /^how\s+(?:old|tall|big|long|far|many \w+|much \w+)\s+(?:is|was|are|were|does|did)\s+(?:the\s+)?(.+)$/i,
    /^(?:who|what|which|when|where)\s+(.+)$/i,
  ];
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

async function wikipediaFact(subject) {
  const url =
    'https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*' +
    '&generator=search&gsrlimit=3&prop=extracts|info&inprop=url&exintro=1&explaintext=1' +
    '&exsentences=5&redirects=1&gsrsearch=' +
    encodeURIComponent(subject);
  const data = await fetchJson(url);
  const pages = ((data.query && data.query.pages) || []).sort((a, b) => a.index - b.index);
  const page = pages.find((p) => p.extract && !/may (also )?refer to:?$/i.test(p.extract.trim()));
  if (!page) return null;
  return {
    fact: `Wikipedia article "${page.title}": ${page.extract.replace(/\s+/g, ' ').trim()}`,
    source: { label: `Wikipedia: ${page.title}`, url: page.fullurl },
  };
}

// ---------- All together ----------

// Returns { facts: [strings for the model], sources: [{label, url}] }.
// Questions where today's date matters. Without this check the model tends to
// mention the date in every answer.
const DATE_CUE =
  /\b(today|tonight|tomorrow|yesterday|date|day|days|week|weekend|month|year|years|time|now|current(ly)?|latest|recent(ly)?|this|next|last|age|old|born|ago|since|until|till|left|how long|when|birthday|christmas|holiday|season|president)\b/i;

export async function lookUp(question) {
  const facts = [];
  const sources = [];

  const math = mathFact(question);
  if (math) facts.push(math);

  const jobs = [];
  const word = wordFromQuestion(question);
  if (word) {
    jobs.push(dictionaryFact(word));
  } else if (isWeatherQuestion(question)) {
    // Without this, a failed lookup would leave the model to guess the weather.
    jobs.push(
      weatherFact(question).catch((err) => {
        console.warn('Weather lookup failed', err);
        return {
          fact: "Weather lookup: the forecast couldn't be loaded right now. Tell the user you can't get the weather at the moment. Don't guess it.",
        };
      })
    );
  } else if (!math) {
    const subject = wikiSubject(question);
    if (subject) jobs.push(wikipediaFact(subject));
  }

  const results = await Promise.allSettled(jobs);
  for (const result of results) {
    if (result.status === 'fulfilled' && result.value) {
      facts.push(result.value.fact);
      if (result.value.source) sources.push(result.value.source);
    } else if (result.status === 'rejected') {
      console.warn('Lookup failed', result.reason);
    }
  }
  // Give the date when the question is about time, or when a looked-up fact
  // (like "is the current president") depends on today's date.
  if (DATE_CUE.test(question) || sources.length) facts.unshift(dateFact());
  return { facts, sources };
}

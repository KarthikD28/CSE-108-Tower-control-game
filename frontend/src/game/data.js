// Airlines, aircraft types, and radio phrasing.

export const AIRLINES = {
  UAL: { name: "United", call: "United", fleet: "MMMHH" },
  AAL: { name: "American", call: "American", fleet: "MMMMH" },
  DAL: { name: "Delta", call: "Delta", fleet: "MMMMH" },
  SWA: { name: "Southwest", call: "Southwest", fleet: "M" },
  ASA: { name: "Alaska", call: "Alaska", fleet: "M" },
  JBU: { name: "JetBlue", call: "JetBlue", fleet: "MMMS" },
  SKW: { name: "SkyWest", call: "SkyWest", fleet: "S" },
  NKS: { name: "Spirit", call: "Spirit Wings", fleet: "M" },
  QFA: { name: "Qantas", call: "Qantas", fleet: "H" },
  BAW: { name: "British Airways", call: "Speedbird", fleet: "MMHHH" },
  VIR: { name: "Virgin Atlantic", call: "Virgin", fleet: "H" },
  ANA: { name: "ANA", call: "All Nippon", fleet: "H" },
  JAL: { name: "Japan Airlines", call: "Japan Air", fleet: "H" },
  KAL: { name: "Korean Air", call: "Korean Air", fleet: "H" },
  DLH: { name: "Lufthansa", call: "Lufthansa", fleet: "MHH" },
  AFR: { name: "Air France", call: "Air France", fleet: "MHH" },
  KLM: { name: "KLM", call: "KLM", fleet: "MHH" },
  UAE: { name: "Emirates", call: "Emirates", fleet: "H" },
  QTR: { name: "Qatar Airways", call: "Qatari", fleet: "H" },
  SIA: { name: "Singapore Airlines", call: "Singapore", fleet: "H" },
  CPA: { name: "Cathay Pacific", call: "Cathay", fleet: "H" },
  THY: { name: "Turkish Airlines", call: "Turkish", fleet: "MH" },
  SWR: { name: "Swiss", call: "Swiss", fleet: "MH" },
  IBE: { name: "Iberia", call: "Iberia", fleet: "MH" },
  ACA: { name: "Air Canada", call: "Air Canada", fleet: "MMH" },
  EIN: { name: "Aer Lingus", call: "Shamrock", fleet: "M" },
  SAS: { name: "SAS", call: "Scandinavian", fleet: "M" },
  AIC: { name: "Air India", call: "Air India", fleet: "H" },
  ELY: { name: "El Al", call: "El Al", fleet: "H" },
  AMX: { name: "Aeromexico", call: "Aeromexico", fleet: "M" },
  WJA: { name: "WestJet", call: "WestJet", fleet: "M" },
  FDX: { name: "FedEx", call: "FedEx", fleet: "H" },
  UPS: { name: "UPS", call: "UPS", fleet: "H" },
};

export const CARGO_AIRLINES = ["FDX", "UPS"];

// radius = half wingspan in meters
export const TYPES = {
  S: [
    { code: "E175", name: "Embraer 175", radius: 13 },
    { code: "CRJ9", name: "CRJ-900", radius: 12.5 },
  ],
  M: [
    { code: "A320", name: "Airbus A320", radius: 18 },
    { code: "A321", name: "Airbus A321neo", radius: 18 },
    { code: "B738", name: "Boeing 737-800", radius: 17.5 },
    { code: "B39M", name: "Boeing 737 MAX 9", radius: 18 },
  ],
  H: [
    { code: "B77W", name: "Boeing 777-300ER", radius: 32 },
    { code: "B789", name: "Boeing 787-9", radius: 30 },
    { code: "A359", name: "Airbus A350-900", radius: 32 },
    { code: "A388", name: "Airbus A380", radius: 40 },
  ],
};

export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export function spokenNumber(num) {
  return String(num);
}

export function makeFlight(airlineCode, sizeHint) {
  const airline = AIRLINES[airlineCode] || AIRLINES.UAL;
  let size = sizeHint || pick(airline.fleet.split(""));
  if (!airline.fleet.includes(size)) size = pick(airline.fleet.split(""));
  let type = pick(TYPES[size]);
  if (type.code === "A388" && !["UAE", "QFA", "BAW", "SIA", "QTR", "DLH", "AFR", "KAL"].includes(airlineCode)) {
    type = TYPES.H[0];
  }
  const number = size === "H" ? 1 + Math.floor(Math.random() * 199) : 100 + Math.floor(Math.random() * 2800);
  return {
    callsign: `${airlineCode}${number}`,
    spoken: `${airline.call} ${spokenNumber(number)}`,
    airline: airline.name,
    airlineCode,
    size,
    type,
  };
}

export function fmtAlt(m) {
  const ft = m * 3.28084;
  if (ft >= 1000) return `${Math.round(ft / 100) * 100 >= 18000 ? "FL" + Math.round(ft / 100) : Math.round(ft / 100) * 100}`;
  return `${Math.round(ft / 10) * 10}`;
}

export const toKnots = (ms) => Math.round(ms * 1.94384);

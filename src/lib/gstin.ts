/**
 * GSTIN helpers: format check, checksum (mod-36 weighted, as used by GSTN), state lookup.
 *
 * Checksum algorithm (verified against 7 GSTINs taken from public GSTN-payload samples):
 *   for i in 0..13: v = value(char) * (i even ? 1 : 2); sum += floor(v / 36) + (v % 36)
 *   check char = alphabet[(36 - sum % 36) % 36]
 */

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export const STATE_NAMES: Record<string, string> = {
  "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh",
  "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan",
  "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh",
  "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura",
  "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
  "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
  "25": "Daman & Diu (legacy code)", "26": "Dadra & Nagar Haveli and Daman & Diu",
  "27": "Maharashtra", "28": "Andhra Pradesh (old code)", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman & Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
  "96": "Foreign country", "97": "Other territory", "99": "Centre jurisdiction",
};

const PAN_ENTITY: Record<string, string> = {
  P: "Individual", C: "Company", F: "Firm / LLP", H: "HUF", A: "Association of persons",
  T: "Trust", B: "Body of individuals", L: "Local authority", J: "Artificial juridical person",
  G: "Government",
};

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z][Z1-9A-J][0-9A-Z]$/;

export function checkChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const idx = ALPHABET.indexOf(first14[i]);
    if (idx < 0) return "?";
    const v = idx * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return ALPHABET[(36 - (sum % 36)) % 36];
}

/** Build a GSTIN with a correct checksum (used for the synthetic sample data). */
export function makeGstin(stateCode: string, pan: string, entityNumber = "1"): string {
  const first14 = `${stateCode}${pan}${entityNumber}Z`;
  return first14 + checkChar(first14);
}

export function normalizeGstin(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, "").toUpperCase();
}

export function panOf(gstin: string): string {
  return gstin.slice(2, 12);
}

export function stateCodeOf(gstin: string): string {
  return gstin.slice(0, 2);
}

export interface GstinReport {
  input: string;
  normalized: string;
  valid: boolean;
  formatOk: boolean;
  checksumOk: boolean;
  stateCode?: string;
  state?: string;
  pan?: string;
  entityType?: string;
  entityNumber?: string;
  expectedCheckChar?: string;
  problems: string[];
}

export function validateGstin(raw: unknown): GstinReport {
  const normalized = normalizeGstin(raw);
  const problems: string[] = [];
  const report: GstinReport = {
    input: String(raw ?? ""),
    normalized,
    valid: false,
    formatOk: false,
    checksumOk: false,
    problems,
  };
  if (normalized.length !== 15) {
    problems.push(`GSTIN must be 15 characters, got ${normalized.length}`);
    return report;
  }
  report.formatOk = GSTIN_REGEX.test(normalized);
  if (!report.formatOk) {
    problems.push("Does not match the GSTIN pattern (2 digits state, 5 letters, 4 digits, 1 letter, entity char, Z, check char)");
  }
  const stateCode = stateCodeOf(normalized);
  report.stateCode = stateCode;
  report.state = STATE_NAMES[stateCode];
  if (!report.state) problems.push(`Unknown state code ${stateCode}`);
  report.pan = panOf(normalized);
  report.entityType = PAN_ENTITY[normalized[5]];
  report.entityNumber = normalized[12];
  report.expectedCheckChar = checkChar(normalized.slice(0, 14));
  report.checksumOk = report.expectedCheckChar === normalized[14];
  if (!report.checksumOk) {
    problems.push(`Checksum mismatch: expected last character "${report.expectedCheckChar}", got "${normalized[14]}" (likely a typo)`);
  }
  report.valid = report.formatOk && report.checksumOk && !!report.state;
  return report;
}

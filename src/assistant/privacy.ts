// Best-effort screening. Chat is never the place for credentials or personal records.
export function looksPrivate(value: string) {
  const text = value.normalize('NFKC').toLowerCase()
  return /@|(?:\p{Nd}[\s./()+-]*){5,}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/u.test(text)
    || /\b(?:password|passcode|otp|code|ssn|itin|social security|dob|date of birth|account number|routing number|my name|my address|phone number|api key|secret key|passport number)\s*(?:is\b(?!\s+(?:in |for |used |needed\b|required\b)|\s*[?.!]*$)|[:=]|\d)/.test(text)
}

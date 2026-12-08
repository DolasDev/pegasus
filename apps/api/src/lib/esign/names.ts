// The name printed on a generated document vs the portal contact who signs it.
//
// A workflow renders the document with its own data (`shipper.name`) and
// creates the portal link with its own contact name; nothing forces the two to
// agree. A mismatch doesn't block signing (a middle initial or a nickname is
// common and legitimate) but the caller is warned when the task is created and
// the certificate shows both names, so the signed copy never silently pairs one
// person's verified identity with another person's printed name.

/** Case, spacing and punctuation don't count: "Jane Q. Customer" = "jane q customer". */
export function normalizeName(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface NameMismatchWarning {
  code: 'SIGNER_NAME_MISMATCH'
  message: string
  documentName: string
  contactName: string
}

/** A warning when the printed name differs from the contact; null when they agree or the document has none. */
export function nameMismatch(
  printedName: string | null,
  contactName: string,
): NameMismatchWarning | null {
  if (printedName === null || printedName.trim() === '') return null
  if (normalizeName(printedName) === normalizeName(contactName)) return null
  return {
    code: 'SIGNER_NAME_MISMATCH',
    message:
      `The document names the shipper "${printedName}", but the portal contact who will sign it is ` +
      `"${contactName}". The task was created; the certificate will show both names. Regenerate the ` +
      `document or update the link's contact if they should match.`,
    documentName: printedName,
    contactName,
  }
}

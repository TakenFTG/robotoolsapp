/**
 * A cell that is safe to open in a spreadsheet.
 *
 * Names and notes are typed by people in the room, and a spreadsheet treats a cell that
 * starts with `=`, `+`, `-` or `@` as a formula. Prefixing those with an apostrophe keeps
 * an exported record a record.
 */
function csvCell(value: string): string {
	const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
	return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Rows of text as CSV, with every cell escaped and made safe to open in a spreadsheet. */
export function toCsv(rows: readonly (readonly string[])[]): string {
	return rows.map((row) => row.map(csvCell).join(',')).join('\n');
}

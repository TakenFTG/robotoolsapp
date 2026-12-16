/**
 * The share-link preview: the built join page with its meta description swapped for one
 * that names the event.
 *
 * The description is built from names anyone can choose — creating a room needs no
 * credentials — so it is untrusted text going into HTML. Two things keep it inert:
 *
 *   - it is HTML-escaped, so it cannot close the attribute or open a tag;
 *   - the replacement is a function, not a string. A replacement *string* gives `$&`, `$'`
 *     and `` $` `` special meaning, and an event called `$'<img onerror=…>` once pasted
 *     the rest of the page into the attribute, which closed it and left the name's own
 *     markup live on the page.
 */

/** The content runs to the quote that opened it, so "Judges' Room" is replaced whole. */
const DESCRIPTION_META = /(<meta\s+name=["']description["']\s+content=)(?:"[^"]*"|'[^']*')/i;

export function escapeHtmlAttribute(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The page with its description replaced, or unchanged if the tag is not there. */
export function withMetaDescription(html: string, description: string): string {
	return html.replace(DESCRIPTION_META, (_match, prefix: string) => `${prefix}"${escapeHtmlAttribute(description)}"`);
}

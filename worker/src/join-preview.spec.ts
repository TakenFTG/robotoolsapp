import { describe, expect, it } from 'vitest';
import { withMetaDescription } from './join-preview';

const PAGE =
	'<html><head><meta name="description" content="Judges\' Room"><link href="/app.css" rel="stylesheet"></head><body></body></html>';

describe('withMetaDescription', () => {
	it('replaces the description', () => {
		expect(withMetaDescription(PAGE, 'You have been invited to Nationals')).toContain(
			'<meta name="description" content="You have been invited to Nationals">'
		);
	});

	it('leaves a page without the tag alone', () => {
		const page = '<html><head></head></html>';
		expect(withMetaDescription(page, 'anything')).toBe(page);
	});

	it.each([
		["$'<img src=x onerror=alert(1)>"],
		['$&<img src=x onerror=alert(1)>'],
		['$`<img src=x onerror=alert(1)>'],
		['"><script>alert(1)</script>'],
		["'><script>alert(1)</script>"]
	])('keeps a hostile name inside the attribute: %s', (name) => {
		const html = withMetaDescription(PAGE, `You have been invited to ${name}`);
		// Everything outside the description is exactly the original page.
		expect(html.startsWith('<html><head><meta name="description" content="')).toBe(true);
		expect(html.endsWith('"><link href="/app.css" rel="stylesheet"></head><body></body></html>')).toBe(true);
		const content = html.slice('<html><head><meta name="description" content="'.length, html.indexOf('"><link'));
		expect(content).not.toMatch(/[<>"']/);
		expect(html.match(/<img|<script/g)).toBeNull();
	});
});

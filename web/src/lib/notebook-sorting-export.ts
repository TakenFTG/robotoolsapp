import { m } from '$lib/paraglide/messages.js';
import type { NotebookDevelopmentStatus } from '@robotools.app/protocol/src/team';
import { toCsv } from './csv';
import { sortByTeamNumber, type TeamInfoAndData } from './team.svelte';

function notebookStatusLabel(status: NotebookDevelopmentStatus): string {
	switch (status) {
		case 'undetermined':
			return m.undetermined_notebook_status();
		case 'not_submitted':
			return m.not_submitted_notebook_status();
		case 'developing':
			return m.developing_notebook_status();
		case 'fully_developed':
			return m.fully_developed_notebook_status();
	}
}

/**
 * What the Notebook Sorting tab records for every team, as CSV in team number order.
 *
 * Season Summary and Absent are "Yes" or blank, never "No". An unticked Season Summary only
 * means nobody ticked it, not that the team failed to submit one; see TeamDataSchema.
 *
 * No rubric scores, for the same reason the results report leaves them out.
 */
export function notebookSortingToCsv(teams: readonly Readonly<TeamInfoAndData>[]): string {
	const header = ['Team', 'Team Name', 'Notebook Status', 'Season Summary', 'Notebook Link', 'Absent'];
	const rows = sortByTeamNumber([...teams]).map((team) => [
		team.number,
		team.name,
		notebookStatusLabel(team.notebookDevelopmentStatus),
		team.hasSeasonSummary ? 'Yes' : '',
		team.notebookLink,
		team.absent ? 'Yes' : ''
	]);
	return toCsv([header, ...rows]);
}

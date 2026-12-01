import { JUDGE_ADVISOR_SINGLETON_ID } from '@robotools.app/protocol/src/access';
import type { NotebookDevelopmentStatus, TeamData } from '@robotools.app/protocol/src/team';
import { uuidv4 } from '@robotools.app/protocol/src/utils';
import type { AnyRouter } from '@robotools.app/wrpc/server/router';
import type { Session } from '@robotools.app/wrpc/server/session';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Authentication } from '../access/authentication';
import { generateAuthToken } from '../access/tokens';
import { auditLog, judges, metadata, teams } from '../db/schema';
import { serverRouter, type ServerContext } from '../server-router';
import { createTestServerContext, sampleTeamInfoAndData, seedTestDatabase } from '../test-utils';
import { getTeamData } from './team';

/** Only a Judge Advisor may put a sorted notebook back to undetermined. */
describe('clearing a notebook status', () => {
	let context: ServerContext & { cleanup: () => void };
	let broadcasts: { name: string; input: unknown }[];
	let session: Session<AnyRouter>;

	const judgeId = uuidv4();
	const team = sampleTeamInfoAndData[0]!;

	const judge = () => Authentication.withFixture({ isAccessControlled: true, authToken: generateAuthToken(), role: 'judge', judgeId });
	const advisor = () =>
		Authentication.withFixture({
			isAccessControlled: true,
			authToken: generateAuthToken(),
			role: 'judge_advisor',
			judgeAdvisorId: JUDGE_ADVISOR_SINGLETON_ID
		});

	function teamData(overrides: Partial<TeamData> = {}): TeamData {
		return {
			id: team.id,
			notebookLink: '',
			hasInnovateAwardSubmissionForm: false,
			notebookDevelopmentStatus: 'undetermined',
			hasSeasonSummary: false,
			absent: false,
			...overrides
		};
	}

	async function sortedAs(notebookDevelopmentStatus: NotebookDevelopmentStatus) {
		await context.db.update(teams).set(teamData({ notebookDevelopmentStatus })).where(eq(teams.id, team.id));
	}

	const call = (procedure: { _def: { _resolver?: (opts: never) => unknown } }, input: unknown, auth: Authentication) =>
		procedure._def._resolver!({ input, session, ctx: { ...context, auth } } as never) as Promise<void>;

	const update = (input: TeamData, auth: Authentication) => call(serverRouter.team.updateTeamData, input, auth);

	const stored = async () => (await getTeamData(context.db)).find((row) => row.id === team.id)!;

	beforeEach(async () => {
		context = createTestServerContext();
		await seedTestDatabase(context);
		await context.db.insert(judges).values({ id: judgeId, name: 'Ada Judge', groupId: 'group-1', authToken: generateAuthToken() });
		await context.db.update(metadata).set({ accessControlEnabled: true });
		broadcasts = [];
		session = {
			getClient: () => ({}) as never,
			broadcast: () =>
				new Proxy(
					{},
					{ get: (_, name) => ({ mutation: async (input: unknown) => void broadcasts.push({ name: String(name), input }) }) }
				) as never,
			getServer: () => {
				throw new Error('getServer() cannot be called from server-side session');
			},
			roomId: 'test-room',
			currentClient: { clientId: 'client-1', deviceId: 'device-1', deviceName: 'Judge Tablet' }
		};
	});

	afterEach(async () => {
		await new Promise((r) => setTimeout(r, 10));
		context.cleanup();
	});

	it.each(['fully_developed', 'developing', 'not_submitted'] as const)('lets a Judge Advisor clear %s', async (status) => {
		await sortedAs(status);
		await update(teamData(), advisor());
		expect((await stored()).notebookDevelopmentStatus).toBe('undetermined');
	});

	it.each(['fully_developed', 'developing', 'not_submitted'] as const)('does not let a judge clear %s', async (status) => {
		await sortedAs(status);
		await update(teamData(), judge());
		expect((await stored()).notebookDevelopmentStatus).toBe(status);
		expect(await context.db.select().from(auditLog)).toHaveLength(0);
	});

	it("saves the rest of a judge's update, and tells every device what was saved", async () => {
		await sortedAs('fully_developed');
		await update(teamData({ hasSeasonSummary: true }), judge());

		const expected = teamData({ hasSeasonSummary: true, notebookDevelopmentStatus: 'fully_developed' });
		expect(await stored()).toEqual(expected);
		expect(broadcasts.find(({ name }) => name === 'onTeamDataUpdate')?.input).toEqual(expected);
	});

	it('does not let a judge clear a status through a bulk update', async () => {
		await sortedAs('developing');
		await call(serverRouter.team.updateAllTeamData, [teamData()], judge());
		expect((await stored()).notebookDevelopmentStatus).toBe('developing');
	});

	it('still lets a judge sort a notebook, or change its category', async () => {
		await sortedAs('undetermined');
		await update(teamData({ notebookDevelopmentStatus: 'fully_developed' }), judge());
		expect((await stored()).notebookDevelopmentStatus).toBe('fully_developed');

		await update(teamData({ notebookDevelopmentStatus: 'developing' }), judge());
		expect((await stored()).notebookDevelopmentStatus).toBe('developing');
	});

	it('still reopens a not submitted team when a judge adds its link', async () => {
		await sortedAs('not_submitted');
		await update(teamData({ notebookLink: 'https://example.com/notebook' }), judge());
		expect((await stored()).notebookDevelopmentStatus).toBe('undetermined');
	});

	it('cannot tell who is asking without access control, so leaves it to the interface', async () => {
		await sortedAs('developing');
		await update(teamData(), Authentication.unauthenticated());
		expect((await stored()).notebookDevelopmentStatus).toBe('undetermined');
	});
});

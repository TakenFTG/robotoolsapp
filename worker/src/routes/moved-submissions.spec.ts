import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { serverRouter, type ServerContext } from '../server-router';
import type { AnyRouter } from '@robotools.app/wrpc/server/router';
import type { Session } from '@robotools.app/wrpc/server/session';
import { createTestDatabase, createTestServerContext, sampleTeamInfoAndData, seedTestDatabase } from '../test-utils';
import {
	engineeringNotebookRubrics,
	judgeGroups,
	judgeGroupsReviewedTeams,
	judgeGroupsSubmissionsCache,
	judges,
	subscriptions
} from '../db/schema';
import { generateAuthToken } from '../access/tokens';
import { uuidv4 } from '@robotools.app/protocol/src/utils';
import { generateNotebookRubricScores } from '@robotools.app/protocol/src/rubric';
import { getEssentialData, updateEssentialData } from './essential';
import { subscribeJudgeGroupTopic, subscribeTopic } from './subscriptions';

const teamId = sampleTeamInfoAndData[0]!.id;
const [groupA, groupB, groupC, judgeId, submissionId] = [uuidv4(), uuidv4(), uuidv4(), uuidv4(), uuidv4()];
const group = (id: string, assignedTeams: string[] = []) => ({ id, name: id, assignedTeams });

describe('moving a scored team to another judge group', () => {
	let context: ServerContext & { cleanup: () => void };
	let sent: { client: string; call: string; input: unknown }[];

	const save = async (groups: ReturnType<typeof group>[]) =>
		updateEssentialData(context.db, { ...(await getEssentialData(context.db)), judgeGroups: groups });

	const holders = async () => ({
		submissions: (await context.db.select().from(judgeGroupsSubmissionsCache)).map((row) => row.judgeGroupId),
		reviewed: (await context.db.select().from(judgeGroupsReviewedTeams)).map((row) => row.judgeGroupId)
	});

	/** A finished notebook rubric, recorded under the given group. */
	async function score(judgeGroupId: string, id = submissionId) {
		await context.db.insert(engineeringNotebookRubrics).values({
			id,
			teamId,
			judgeId,
			rubric: generateNotebookRubricScores(),
			notes: '',
			innovateAwardNotes: '',
			timestamp: 1
		});
		await context.db.insert(judgeGroupsSubmissionsCache).values({ judgeGroupId, teamId, judgeId, enrId: id, timestamp: 1, score: 10 });
		await context.db.insert(judgeGroupsReviewedTeams).values({ judgeGroupId, teamId });
	}

	beforeEach(async () => {
		context = createTestServerContext();
		await seedTestDatabase(context);
		await save([group(groupA, [teamId]), group(groupB), group(groupC)]);
		await context.db.insert(judges).values({ id: judgeId, name: 'Judge', groupId: groupB, authToken: generateAuthToken() });
		sent = [];
	});

	afterEach(async () => {
		await new Promise((resolve) => setTimeout(resolve, 10));
		context.cleanup();
	});

	it('takes its submissions along', async () => {
		await score(groupA);
		await save([group(groupA), group(groupB, [teamId]), group(groupC)]);
		expect(await holders()).toEqual({ submissions: [groupB], reviewed: [groupB] });
	});

	it('keeps them when the old group is deleted in the same save', async () => {
		await score(groupA);
		await save([group(groupB, [teamId]), group(groupC)]);
		expect(await holders()).toEqual({ submissions: [groupB], reviewed: [groupB] });
	});

	it('keeps them when the team is unassigned first and assigned later', async () => {
		await score(groupA);
		await save([group(groupA), group(groupB), group(groupC)]);
		expect((await holders()).submissions).toEqual([groupA]);
		await save([group(groupA), group(groupB, [teamId]), group(groupC)]);
		expect(await holders()).toEqual({ submissions: [groupB], reviewed: [groupB] });
	});

	it("leaves another group's second look at the team alone", async () => {
		await score(groupC);
		await save([group(groupA), group(groupB, [teamId]), group(groupC)]);
		expect(await holders()).toEqual({ submissions: [groupC], reviewed: [groupC] });
	});

	it('tells both groups, taking away before giving', async () => {
		await score(groupA);
		for (const [client, groups] of [
			['advisor', [groupA, groupB]],
			['judge-b', [groupB]]
		] as const) {
			await subscribeJudgeGroupTopic(context.db, client, [...groups], 'submissions', false);
			await subscribeJudgeGroupTopic(context.db, client, [...groups], 'reviewedTeams', false);
		}
		const client = (name: string) =>
			new Proxy({}, { get: (_, call: string) => ({ mutation: async (input: unknown) => void sent.push({ client: name, call, input }) }) });
		const session = {
			getClient: client,
			broadcast: () => client('everyone'),
			roomId: 'room',
			currentClient: { clientId: 'advisor', deviceId: uuidv4(), deviceName: 'Device' }
		} as unknown as Session<AnyRouter>;

		await serverRouter.judge.updateJudgeGroups._def._resolver!({
			input: [group(groupA), group(groupB, [teamId]), group(groupC)],
			session,
			ctx: context
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 10));

		const calls = (name: string) => sent.filter((entry) => entry.client === name).map((entry) => entry.call);
		expect(calls('advisor').filter((call) => call.startsWith('onSubmission'))).toEqual(['onSubmissionRemoved', 'onSubmissionCacheUpdate']);
		expect(calls('advisor').filter((call) => call.startsWith('onReviewed'))).toEqual(['onReviewedTeamRemoved', 'onReviewedTeamsUpdate']);
		expect(calls('judge-b')).toEqual(['onSubmissionCacheUpdate', 'onReviewedTeamsUpdate']);
	});
});

describe('subscriptions', () => {
	it('skips a judge group that no longer exists and keeps the others', async () => {
		const { db, sqlite, cleanup } = createTestDatabase();
		// As in production; without it the missing group would be accepted.
		sqlite.pragma('foreign_keys = ON');
		await db.insert(judgeGroups).values({ id: groupA, name: 'A' });

		expect(await subscribeJudgeGroupTopic(db, 'client', [groupB, groupA], 'submissions', true)).toEqual([groupA]);
		expect(await subscribeJudgeGroupTopic(db, 'client', [], 'submissions', true)).toEqual([]);
		cleanup();
	});

	it('holds one row for a topic however often a client subscribes', async () => {
		const { db, cleanup } = createTestDatabase();
		await subscribeTopic(db, 'client', 'devices');
		await subscribeTopic(db, 'client', 'devices');
		expect(await db.select().from(subscriptions).where(eq(subscriptions.id, 'client'))).toHaveLength(1);
		cleanup();
	});
});

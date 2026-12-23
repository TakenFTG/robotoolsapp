import type { EssentialData } from '@robotools.app/protocol/src/event';
import { announceAudit, recordAudit } from '../audit/log';
import { EssentialDataSchema, EventNicknameSchema } from '@robotools.app/protocol/src/event';
import { z } from 'zod';
import { DIVISION_LABEL_MAX_LENGTH } from '@robotools.app/protocol/src/group';
import {
	awards,
	judgeGroups,
	judgeGroupsAssignedTeams,
	judgeGroupsReviewedTeams,
	judgeGroupsSubmissionsCache,
	metadata,
	teams
} from '../db/schema';
import type { DatabaseOrTransaction, ServerContext } from '../server-router';
import type { Award, AwardType } from '@robotools.app/protocol/src/award';
import { and, eq, getTableColumns, ne, sql, SQL } from 'drizzle-orm';
import type { TeamInfo } from '@robotools.app/protocol/src/team';
import type { JudgeGroup } from '@robotools.app/protocol/src/judging';
import type { SubmissionCache } from '@robotools.app/protocol/src/rubric';
import { broadcastJudgeGroupTopic, type ClientSource } from './subscriptions';
import type { SQLiteInsertValue, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { ClientRouter } from '../client-router';
import type { WRPCRootObject } from '@robotools.app/wrpc/server';
import { transaction } from '../utils';
import { getFinalAwardNominations } from './judging';
import { getTeamData } from './team';
import { getJudges } from './judge';
import { JUDGE_ADVISOR_SINGLETON_ID, generateAuthToken, uncontrolledAuthentication } from '@robotools.app/protocol/src/access';
import { assertAuthenticatedJudgeAdvisor, upsertJudgeAdvisorAuthToken } from '../access/tokens';
import { getRoomGroupId } from '../group/gateway';
import { WRPCError } from '@robotools.app/wrpc/server/types';
import type { RoomState } from './handshake';
import { broadcastDeviceListUpdate } from './device';
import { syncRoomRegistration } from '../admin/register';
import { notifyAuthenticationChange } from './notify';

export async function getAwards(db: DatabaseOrTransaction, type?: AwardType): Promise<Award[]> {
	// JERRY: explicit type definition is needed to cast acceptedGrades from unknown to AwardType[]
	if (type) {
		return db.select().from(awards).where(eq(awards.type, type)).orderBy(awards.position) as Promise<Award[]>;
	}
	return db.select().from(awards).orderBy(awards.position) as Promise<Award[]>;
}

export async function getTeamInfos(db: DatabaseOrTransaction, group?: string): Promise<TeamInfo[]> {
	const neededColumns = {
		id: teams.id,
		number: teams.number,
		name: teams.name,
		city: teams.city,
		state: teams.state,
		country: teams.country,
		shortName: teams.shortName,
		school: teams.school,
		grade: teams.grade,
		group: teams.group
	};
	if (group) {
		return db.select(neededColumns).from(teams).where(eq(teams.group, group));
	} else {
		return db.select(neededColumns).from(teams);
	}
}

export async function getJudgeGroups(db: DatabaseOrTransaction): Promise<JudgeGroup[]> {
	const rows = await db
		.select({ id: judgeGroups.id, name: judgeGroups.name, teamId: teams.id, order: judgeGroupsAssignedTeams.order })
		.from(judgeGroups)
		.leftJoin(judgeGroupsAssignedTeams, eq(judgeGroupsAssignedTeams.judgeGroupId, judgeGroups.id))
		.leftJoin(teams, eq(teams.id, judgeGroupsAssignedTeams.teamId))
		.orderBy(judgeGroupsAssignedTeams.order);

	const groupsMap = new Map<string, JudgeGroup>();
	for (const row of rows) {
		let group = groupsMap.get(row.id);
		if (!group) {
			group = { id: row.id, name: row.name, assignedTeams: [] };
			groupsMap.set(row.id, group);
		}
		if (row.teamId) {
			group.assignedTeams.push(row.teamId);
		}
	}
	return Array.from(groupsMap.values());
}

export async function hasEssentialData(db: DatabaseOrTransaction): Promise<boolean> {
	const metadataRows = await db.select().from(metadata).limit(1);
	return metadataRows.length > 0;
}

export async function getEssentialData(db: DatabaseOrTransaction): Promise<EssentialData> {
	return transaction(db, async (tx) => {
		const metadataRows = await tx.select().from(metadata).limit(1);
		if (metadataRows.length === 0) {
			throw new Error('No metadata found');
		}

		return {
			robotEventsSku: metadataRows[0].robotEventsSku,
			robotEventsEventId: metadataRows[0].robotEventsEventId,
			divisionId: metadataRows[0].divisionId,
			eventName: metadataRows[0].eventName,
			eventNickname: metadataRows[0].eventNickname,
			program: metadataRows[0].program,
			eventGradeLevel: metadataRows[0].eventGradeLevel,
			judgingMethod: metadataRows[0].judgingMethod,
			judgingStep: metadataRows[0].judgingStep,
			accessControlEnabled: metadataRows[0].accessControlEnabled,
			awards: await getAwards(tx),
			teamInfos: await getTeamInfos(tx),
			judgeGroups: await getJudgeGroups(tx)
		};
	});
}

/** Judging records that followed a team to its new judge group, for announceMovedSubmissions. */
export interface MovedSubmissions {
	/** The rows as they now stand, each with the group it came from. */
	submissions: { from: string; cache: SubmissionCache }[];
	reviewedTeams: { from: string; to: string; teamId: string }[];
}

/**
 * Take a team's submission records along when it moves to another judge group.
 *
 * Only for teams whose assignment changed, and only the rows held by the group they left:
 * a second interview by some other group is that group's work and stays with it. A team that
 * was in no group has no group to have left, so whatever it has comes along. Moving a team
 * can take two saves, one to take it out and one to put it back.
 *
 * Run before old groups are deleted, because deleting a group cascades to these rows.
 */
async function moveSubmissions(tx: DatabaseOrTransaction, values: JudgeGroup[]): Promise<MovedSubmissions> {
	const moved: MovedSubmissions = { submissions: [], reviewedTeams: [] };
	const previousGroups = new Map((await tx.select().from(judgeGroupsAssignedTeams)).map((row) => [row.teamId, row.judgeGroupId]));

	for (const { id: to, assignedTeams } of values) {
		for (const teamId of assignedTeams) {
			const previous = previousGroups.get(teamId);
			if (previous === to) {
				continue;
			}

			const cacheRows = and(
				eq(judgeGroupsSubmissionsCache.teamId, teamId),
				previous ? eq(judgeGroupsSubmissionsCache.judgeGroupId, previous) : ne(judgeGroupsSubmissionsCache.judgeGroupId, to)
			);
			const caches = (await tx.select().from(judgeGroupsSubmissionsCache).where(cacheRows)) as SubmissionCache[];
			if (caches.length > 0) {
				await tx.update(judgeGroupsSubmissionsCache).set({ judgeGroupId: to }).where(cacheRows);
				moved.submissions.push(...caches.map((cache) => ({ from: cache.judgeGroupId, cache: { ...cache, judgeGroupId: to } })));
			}

			const reviewedRows = and(
				eq(judgeGroupsReviewedTeams.teamId, teamId),
				previous ? eq(judgeGroupsReviewedTeams.judgeGroupId, previous) : ne(judgeGroupsReviewedTeams.judgeGroupId, to)
			);
			const reviewed = await tx.select().from(judgeGroupsReviewedTeams).where(reviewedRows);
			if (reviewed.length > 0) {
				await tx.delete(judgeGroupsReviewedTeams).where(reviewedRows);
				await tx.insert(judgeGroupsReviewedTeams).values({ judgeGroupId: to, teamId }).onConflictDoNothing();
				moved.reviewedTeams.push(...reviewed.map((row) => ({ from: row.judgeGroupId, to, teamId })));
			}
		}
	}

	return moved;
}

/**
 * Tell both groups about submissions that changed hands.
 *
 * Removals go first and are waited for: a Judge Advisor's device follows every group and
 * files a submission under its id alone, so a removal arriving last would drop the row.
 */
export async function announceMovedSubmissions(db: DatabaseOrTransaction, source: ClientSource, moved: MovedSubmissions): Promise<void> {
	try {
		for (const { from, cache } of moved.submissions) {
			const submissionId = cache.tiId ?? cache.enrId ?? cache.tnId;
			if (submissionId) {
				await broadcastJudgeGroupTopic(db, from, 'submissions', source, async (client) =>
					client.onSubmissionRemoved.mutation({ judgeGroupId: from, teamId: cache.teamId, submissionId })
				);
			}
			await broadcastJudgeGroupTopic(db, cache.judgeGroupId, 'submissions', source, async (client) =>
				client.onSubmissionCacheUpdate.mutation(cache)
			);
		}
		for (const { from, to, teamId } of moved.reviewedTeams) {
			await broadcastJudgeGroupTopic(db, from, 'reviewedTeams', source, async (client) =>
				client.onReviewedTeamRemoved.mutation({ judgeGroupId: from, teamId })
			);
			await broadcastJudgeGroupTopic(db, to, 'reviewedTeams', source, async (client) =>
				client.onReviewedTeamsUpdate.mutation({ judgeGroupId: to, teamId })
			);
		}
	} catch (error) {
		// The move is already saved, and devices reload these lists when they reconnect.
		console.error('Failed to announce moved submissions:', error);
	}
}

export async function updateEssentialData(db: DatabaseOrTransaction, essentialData: EssentialData): Promise<MovedSubmissions> {
	const buildConflictUpdateColumns = <T extends SQLiteTable, Q extends keyof T['_']['columns']>(table: T, columns: Q[]) => {
		const cls = getTableColumns(table);
		return columns.reduce(
			(acc, column) => {
				const colName = cls[column].name;
				acc[column] = sql.raw(`excluded.${colName}`);
				return acc;
			},
			{} as Record<Q, SQL>
		);
	};

	async function updateInsertAndDeleteAwards(tx: DatabaseOrTransaction, values: Award[]) {
		type AwardInDB = SQLiteInsertValue<typeof awards>;

		const valuesInDB = values.map((v, i) => ({ ...v, position: i }));

		// Use for loop instead of bulk insert/delete to avoid SQLite error
		// See: https://github.com/drizzle-team/drizzle-orm/issues/2479
		const allAwards = await tx.select().from(awards);
		for (const v of allAwards) {
			if (!valuesInDB.some((v2) => v2.name === v.name)) {
				await tx.delete(awards).where(eq(awards.name, v.name));
			}
		}

		for (const v of valuesInDB) {
			await tx
				.insert(awards)
				.values(v)
				.onConflictDoUpdate({
					target: [awards.name],
					set: buildConflictUpdateColumns(awards, Object.keys(v) as (keyof AwardInDB)[])
				});
		}
	}

	async function updateInsertAndDeleteTeams(tx: DatabaseOrTransaction, values: TeamInfo[]) {
		// Use for loop instead of bulk insert/delete to avoid SQLite error
		// See: https://github.com/drizzle-team/drizzle-orm/issues/2479
		const allTeams = await tx.select().from(teams);
		for (const v of allTeams) {
			if (!values.some((v2) => v2.id === v.id)) {
				await tx.delete(teams).where(eq(teams.id, v.id));
			}
		}

		for (const v of values) {
			await tx
				.insert(teams)
				.values(v)
				.onConflictDoUpdate({
					target: [teams.id],
					set: buildConflictUpdateColumns(teams, Object.keys(v) as (keyof TeamInfo)[])
				});
		}
	}

	async function updateInsertAndDeleteJudgeGroups(tx: DatabaseOrTransaction, values: JudgeGroup[]): Promise<MovedSubmissions> {
		for (const v of values) {
			await tx
				.insert(judgeGroups)
				.values(v)
				.onConflictDoUpdate({
					target: [judgeGroups.id],
					set: buildConflictUpdateColumns(judgeGroups, ['id', 'name'])
				});
		}

		// New groups must exist before submissions move into them, and old ones must still exist.
		const moved = await moveSubmissions(tx, values);

		// Use for loop instead of bulk insert/delete to avoid SQLite error
		// See: https://github.com/drizzle-team/drizzle-orm/issues/2479
		const allJudgeGroups = await tx.select().from(judgeGroups);
		for (const v of allJudgeGroups) {
			if (!values.some((v2) => v2.id === v.id)) {
				await tx.delete(judgeGroups).where(eq(judgeGroups.id, v.id));
			}
		}

		const assignedTeams = values.flatMap((v) => v.assignedTeams.map((t) => ({ judgeGroupId: v.id, teamId: t })));

		await tx.delete(judgeGroupsAssignedTeams);

		// for (const v of assignedTeams) {
		// 	await tx.insert(judgeGroupsAssignedTeams).values(v);
		// }
		for (let i = 0; i < assignedTeams.length; i++) {
			await tx.insert(judgeGroupsAssignedTeams).values({ ...assignedTeams[i], order: i });
		}

		return moved;
	}

	return transaction(db, async (tx) => {
		// Metadata is replaced wholesale from EssentialData, which the client owns and which
		// deliberately knows nothing about groups, ref links or retention. Read those first and
		// put them back — the nickname too, which has its own call — or every trip through event setup would quietly detach the room from
		// its group and its referee notes, and reset its retention clock.
		const [existing] = await tx
			.select({
				groupId: metadata.groupId,
				retentionWarningSentAt: metadata.retentionWarningSentAt,
				lastActivityAt: metadata.lastActivityAt,
				linkedRefRoomId: metadata.linkedRefRoomId,
				linkedRefEventName: metadata.linkedRefEventName,
				eventNickname: metadata.eventNickname
			})
			.from(metadata)
			.limit(1);

		await tx.delete(metadata);
		await tx.insert(metadata).values({
			...essentialData,
			// Owned by setEventNickname, not by setup; see EssentialDataSchema.
			eventNickname: existing?.eventNickname ?? null,
			groupId: existing?.groupId ?? null,
			retentionWarningSentAt: existing?.retentionWarningSentAt ?? null,
			lastActivityAt: existing?.lastActivityAt ?? null,
			linkedRefRoomId: existing?.linkedRefRoomId ?? null,
			linkedRefEventName: existing?.linkedRefEventName ?? null
		});
		await updateInsertAndDeleteAwards(tx, essentialData.awards);
		await updateInsertAndDeleteTeams(tx, essentialData.teamInfos);
		return updateInsertAndDeleteJudgeGroups(tx, essentialData.judgeGroups);
	});
}

export function buildEssentialRoute(w: WRPCRootObject<object, ServerContext, Record<string, never>>) {
	return {
		updateEssentialData: w.procedure.input(EssentialDataSchema).mutation(async ({ ctx, input, session }) => {
			const wasAccessControlEnabled = await ctx.network.isAccessControlEnabled();
			if (wasAccessControlEnabled) {
				assertAuthenticatedJudgeAdvisor(ctx.auth);
			}

			if (wasAccessControlEnabled !== input.accessControlEnabled) {
				if (input.accessControlEnabled) {
					// The room is protected by links alone: every person holds their own, it is
					// emailed rather than read aloud, and it can be rotated for one person
					// without disturbing anyone else.
					const authentication = {
						isAccessControlled: true as const,
						authToken: generateAuthToken(),
						role: 'judge_advisor' as const,
						judgeAdvisorId: JUDGE_ADVISOR_SINGLETON_ID
					};

					// Client ACK first — if this fails, leave AC flag and attachment unchanged.
					notifyAuthenticationChange(session.getClient<ClientRouter>(session.currentClient.clientId), authentication);

					await upsertJudgeAdvisorAuthToken(ctx.db, authentication.authToken);
					ctx.auth.setAuthentication(authentication);
				} else {
					// SAFETY: a room in an event group is opened by group credentials. Turning
					// access control off would make it open to anyone while it still appears
					// in the group's division list — a room the group cannot actually protect.
					// Leaving the group is the deliberate step that makes this safe.
					if (await getRoomGroupId(ctx.db)) {
						throw new WRPCError('Remove this division from its event group before turning off access control');
					}

					const authentication = uncontrolledAuthentication;

					// Client ACK first — if this fails, leave AC flag and attachment unchanged.
					notifyAuthenticationChange(session.getClient<ClientRouter>(session.currentClient.clientId), authentication);

					ctx.auth.setAuthentication(authentication);
				}

				// SAFETY: Must kick every other client when AC toggles.
				// With AC on, authorizeConnect only accepts controlled attachments, and DO
				// single-concurrency means no reconnect can slip in before the flag is written
				// below. Mutations then trust that uncontrolled sockets cannot exist while AC
				// is on (no per-mutation requireAuthenticated). Do not remove or narrow this kick.
				await ctx.network.kickOtherClients(session.currentClient.clientId);
				// Always broadcast: already-offline kicks do not get a webSocketClose update.
				broadcastDeviceListUpdate(ctx, session);
			}

			const moved = await updateEssentialData(ctx.db, input);
			announceAudit(ctx.db, session, [
				await recordAudit(ctx.db, ctx.auth, session, {
					action: 'event_setup_changed',
					details:
						wasAccessControlEnabled !== input.accessControlEnabled
							? { before: wasAccessControlEnabled, after: input.accessControlEnabled }
							: {}
				})
			]);

			// An event renamed mid-weekend should not stay listed under its old name.
			await syncRoomRegistration(ctx);

			// Teams may have changed; a linked ref room shows this division's list.
			const [link] = await ctx.db.select({ refRoomId: metadata.linkedRefRoomId }).from(metadata).limit(1);
			if (link?.refRoomId) {
				ctx.refLink.teamsChanged(link.refRoomId);
			}

			// Do not wait for the broadcast to complete
			void readRoomState(ctx.db).then((message) => {
				session.broadcast<ClientRouter>().onEventSetupUpdate.mutation(message);
			});
			void announceMovedSubmissions(ctx.db, session, moved);
		}),

		/**
		 * Give the event a short name for every judge's event switcher, or clear it with null.
		 *
		 * Its own call rather than part of event setup so a Judge Advisor can set it from the
		 * switcher, where the long name is the problem, without walking through setup.
		 */
		setEventNickname: w.procedure
			.input(z.object({ nickname: EventNicknameSchema.nullable() }))
			.mutation(async ({ ctx, input, session }) => {
				if (await ctx.network.isAccessControlEnabled()) {
					assertAuthenticatedJudgeAdvisor(ctx.auth);
				}
				if (!(await hasEssentialData(ctx.db))) {
					throw new WRPCError('This event has not been set up yet');
				}

				await storeEventNickname(ctx.db, input.nickname);

				// In an event group the nickname is also the division's label, so group advisors
				// see the same name. Cleared, the label goes back to the event's own name.
				const groupId = await getRoomGroupId(ctx.db);
				if (groupId && ctx.roomId) {
					const { eventName } = await getEssentialData(ctx.db);
					const label = input.nickname ?? eventName.slice(0, DIVISION_LABEL_MAX_LENGTH).trim();
					try {
						await ctx.network.group.relabel(groupId, ctx.roomId, label);
					} catch (error) {
						console.error('Failed to relabel division in its event group:', error);
					}
				}
				announceAudit(ctx.db, session, [
					await recordAudit(ctx.db, ctx.auth, session, {
						action: 'event_setup_changed',
						details: {}
					})
				]);

				// Every judge's switcher should pick the new name up without reconnecting.
				void readRoomState(ctx.db).then((message) => {
					session.broadcast<ClientRouter>().onEventSetupUpdate.mutation(message);
				});
			})
	};
}

/**
 * Store the event's nickname, or clear it with null.
 *
 * A nickname the same as the event's own name is stored as no nickname. That is what an
 * event group's division label usually starts as, and showing the same long name twice in
 * the switcher helps nobody.
 */
export async function storeEventNickname(db: DatabaseOrTransaction, nickname: string | null): Promise<void> {
	const [row] = await db.select({ eventName: metadata.eventName }).from(metadata).limit(1);
	await db.update(metadata).set({ eventNickname: nickname && nickname !== row?.eventName ? nickname : null });
}

/** The room as it now stands, for broadcasting to every client after setup changes. */
export function readRoomState(db: DatabaseOrTransaction): Promise<RoomState> {
	return transaction(db, async (tx) => {
		return {
			essentialData: await getEssentialData(tx),
			teamData: await getTeamData(tx),
			judges: await getJudges(tx),
			finalAwardNominations: await getFinalAwardNominations(tx)
		} satisfies RoomState;
	});
}

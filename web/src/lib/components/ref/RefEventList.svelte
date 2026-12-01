<script lang="ts">
	import { m } from '$lib/paraglide/messages.js';
	import { dialogs } from '$lib/index.svelte';
	import { refApp } from '$lib/ref/ref-app.svelte';
	import { shownNickname, type SavedRefEvent } from '$lib/ref/saved-events';
	import Button from '$lib/components/m3/Button.svelte';

	interface Props {
		events: SavedRefEvent[];
		/** The event open now, shown as such and not offered to switch to. */
		currentRoomId?: string | null;
		onOpen: (roomId: string) => void;
	}

	let { events, currentRoomId = null, onOpen }: Props = $props();

	function who(event: SavedRefEvent): string | null {
		if (!event.refName) {
			return null;
		}
		const role = event.role === 'head_referee' ? m.ref_role_head_referee() : event.role === 'referee' ? m.ref_role_referee() : null;
		return role ? `${event.refName} (${role})` : event.refName;
	}

	/** A Head Ref names the event they have open for every ref; only an open room can be told. */
	function canRenameForEveryone(event: SavedRefEvent): boolean {
		return event.roomId === currentRoomId && event.roomId === refApp.roomId && refApp.isHeadReferee;
	}

	/** Otherwise a name is this device's own, and there is no point offering one that the Head Ref's would hide. */
	function canRename(event: SavedRefEvent): boolean {
		return canRenameForEveryone(event) || !event.sharedNickname;
	}

	async function rename(event: SavedRefEvent) {
		const forEveryone = canRenameForEveryone(event);
		const name = event.eventName ?? m.ref_event_unnamed();
		const nickname = await dialogs.showPrompt({
			title: m.event_nickname_title(),
			message: forEveryone ? m.ref_event_shared_nickname_message({ name }) : m.ref_event_nickname_message({ name }),
			defaultValue: shownNickname(event) ?? '',
			placeholder: m.event_nickname_placeholder(),
			confirmText: m.event_nickname_save()
		});
		if (nickname === null) {
			return;
		}
		if (!forEveryone) {
			refApp.setDeviceNickname(event.roomId, nickname);
			return;
		}
		try {
			// The prompt can outlast the event it was opened for; never name a different one.
			if (!canRenameForEveryone(event)) {
				throw new Error(m.ref_event_nickname_not_open());
			}
			await refApp.setSharedNickname(nickname);
		} catch (error) {
			await dialogs.showAlert({
				title: m.ref_something_went_wrong(),
				message: error instanceof Error ? error.message : String(error)
			});
		}
	}

	async function forget(event: SavedRefEvent) {
		const current = event.roomId === currentRoomId;
		const confirmed = await dialogs.showConfirmation({
			title: current ? m.ref_sign_out_title() : m.ref_forget_event_title(),
			message: current ? m.ref_sign_out_message() : m.ref_forget_event_message({ name: event.eventName ?? m.ref_event_unnamed() }),
			confirmText: current ? m.ref_sign_out() : m.ref_forget_event()
		});
		if (confirmed) {
			refApp.forgetEvent(event.roomId);
		}
	}
</script>

<ul class="flex flex-col gap-2">
	{#each events as event (event.roomId)}
		{@const current = event.roomId === currentRoomId}
		{@const person = who(event)}
		{@const nickname = shownNickname(event)}
		<li
			class={[
				'flex items-center gap-2 rounded-xl p-1 pl-2',
				current ? 'bg-secondary-container text-on-secondary-container' : 'bg-surface-container'
			]}
		>
			<button
				type="button"
				class="state-layer min-w-0 flex-1 rounded-lg px-2 py-2 text-left disabled:cursor-default"
				disabled={current}
				aria-current={current ? 'true' : undefined}
				onclick={() => onOpen(event.roomId)}
			>
				<span class="block truncate text-title-medium">{nickname ?? event.eventName ?? m.ref_event_unnamed()}</span>
				{#if nickname && event.eventName}
					<span class="block truncate text-body-small opacity-80">{event.eventName}</span>
				{/if}
				<span class="block truncate text-body-small opacity-80">
					{[current ? m.ref_event_open_now() : null, person].filter(Boolean).join(' · ')}
				</span>
			</button>
			{#if canRename(event)}
				<Button variant="text" compact onclick={() => rename(event)}>
					{m.event_nickname_rename()}
				</Button>
			{/if}
			<Button variant="text" compact onclick={() => forget(event)}>
				{current ? m.ref_sign_out() : m.ref_forget_event()}
			</Button>
		</li>
	{/each}
</ul>

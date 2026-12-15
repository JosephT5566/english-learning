<svelte:options runes={true} />

<script lang="ts">
	import ContextFace from '$lib/components/ContextFace.svelte';
	import { contextFaces } from '$lib/review/presentation';
	import { Popover } from 'bits-ui';
	import type { DialogueResponse, ReviewContext, ReviewDecision } from '$lib/api/contracts';
	import type { CardAnswer, StudyCard } from '$lib/review/presentation';
	import type { StudyDirection } from '$lib/types';
	import { canAnswerCard } from '$lib/review/interaction';
	import _clamp from 'lodash/clamp';
	import Icon from '@iconify/svelte';
	import classNames from 'classnames';
	import { onDestroy, tick } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import Modal from '$lib/components/Modal.svelte';

	type ContextReason = NonNullable<DialogueResponse['code']>;
	type ContextState = 'ready' | 'loading' | 'fallback';

	// 透過 runes 取得 props
	let {
		wordList = [],
		studyDirection = 'EN_ZH',
		onAnswer,
		onComplete,
		answerDisabled = false,
		contextual = false,
		contexts = {},
		contextReasons = {},
		contextState = 'fallback',
		pageTurn = false,
	}: {
		wordList?: readonly StudyCard[];
		studyDirection?: StudyDirection;
		onAnswer?: (answer: CardAnswer) => void;
		onComplete?: () => void;
		answerDisabled?: boolean;
		contextual?: boolean;
		pageTurn?: boolean;
		contextReasons?: Readonly<Record<string, ContextReason | undefined>>;
		contexts?: Readonly<Record<string, ReviewContext | undefined>>;
		contextState?: ContextState | Readonly<Record<string, ContextState>>;
	} = $props();

	const revealed = new SvelteMap<string, { context: ReviewContext | undefined; state: ContextState; reason: ContextReason | undefined }>();
	export function hasFlipped(cardId: string) {
		return revealed.has(cardId);
	}
	function cardContext(id: string) {
		const state = typeof contextState === 'string' ? contextState : contextState[id] ?? 'fallback';
		const frozen = revealed.get(id);
		const reason = contextReasons[id];
		if (frozen?.state === 'loading' && state !== 'loading') {
			return { context: frozen.context, state: 'fallback' as const, reason };
		}
		return frozen ?? { context: contexts[id], state, reason };
	}

	let root: HTMLDivElement | undefined = $state(); // .swipe
	let cardsWrap: HTMLDivElement | undefined = $state(); // .swipe--cards

	type Scratch = {
		x: number;
		y: number;
		rot: number;
		down: boolean;
		startX: number;
		startY: number;
		pointerId: number;
		isBack: boolean; // ⇦ front/back state
		dragging: boolean;
		moveHist: { x: number; y: number; t: number }[]; // 近期移動歷史，用於估算速度
	};
	const scratch = new WeakMap<HTMLElement, Scratch>();

	// UI state（runes）
	let swipeX = $state(0);
	let isTopCardBack = $state(false);
	const warningDescriptionId = $props.id();
	let warningOpen = $state(false);
	let turning = $state(false);
	let turnController: AbortController | undefined;
	const PREPARE_TIMEOUT_MS = 5000;
	let isClickAndSwiping = $state(false);
	let currentWordIndex = $state(0);
	let currentWord = $derived(wordList[currentWordIndex] ?? null);
	// Primitive keys: a refreshed word object with the same id keeps its DOM node and face.
	const currentCardKey = $derived(currentWord ? `${currentWord.id ?? 'no-id'}-${currentWordIndex}` : '');
	const cardKeys = $derived(wordList.map((c, i) => `${c.id ?? 'no-id'}-${i}`).join('|'));
	let isEnded = $derived(currentWordIndex >= wordList.length);
	const hasCards = $derived(wordList.length > 0);
	let modalOpen = $state(false);
	let modalContent = $state('');
	let announcement = $state('');
	let completionEmitted = false;
	const timers = new SvelteSet<ReturnType<typeof setTimeout>>();

	const answerOptions: {
		decision: ReviewDecision;
		label: string;
		shortcut: string;
		isYes: boolean;
		icon: string;
	}[] = [
		{
			decision: 'no',
			label: 'Forgot',
			shortcut: '1',
			isYes: false,
			icon: 'solar:close-square-bold',
		},
		{
			decision: 'no_a_bit',
			label: 'Hard',
			shortcut: '2',
			isYes: false,
			icon: 'solar:close-square-outline',
		},
		{
			decision: 'yes_a_bit',
			label: 'Almost',
			shortcut: '3',
			isYes: true,
			icon: 'solar:check-square-outline',
		},
		{
			decision: 'yes',
			label: 'Knew it',
			shortcut: '4',
			isYes: true,
			icon: 'solar:check-square-bold',
		},
	];

	const THRESHOLD = 200; // fly-out decision
	const MOVE_OUT_MULT = 1.5;
	const VELOCITY_THRESHOLD = 0.6; // px/ms ≈ 600px/s，超過視為快速滑動（fling）

	const yesOpacity = $derived(swipeX > 0 ? Math.min(Math.abs(swipeX) / THRESHOLD, 1) : 0);
	const noOpacity = $derived(swipeX < 0 ? Math.min(Math.abs(swipeX) / THRESHOLD, 1) : 0);

	// $effect(() => {
	// 	console.log('isEnded', isEnded);
	// });
	// $effect(() => {
	// 	console.log('Current word index', currentWordIndex);
	// });

	// $effect(() => {
	// 	console.log('new Fields', $newFields);
	// });

	// Warning: this function is called when the card flips or is swiped away, make sure related logic is correct.
	function topCardEl(): HTMLElement | null {
		if (!cardsWrap) return null;
		// first non-removed card (highest z) is the last child
		const els = Array.from(cardsWrap.querySelectorAll<HTMLElement>('.swipe--card'));
		const topCard = els.find((el) => !el.dataset.removed) || null;

		return topCard;
	}

	function updateLayoutStack() {
		if (!cardsWrap) return;
		const els = Array.from(cardsWrap.querySelectorAll<HTMLElement>('.swipe--card')).filter(
			(el) => !el.dataset.removed
		);

		els.forEach((el, i) => {
			const scale = (20 - i) / 20;
			const translateY = -10 * i;
			const opacity = (10 - i) / 10;
			el.style.opacity = String(opacity);
			el.style.zIndex = String(els.length - i);
			el.style.transform = `scale(${scale}) translateY(${translateY}px)`;
		});
	}

	function setBadge(x: number) {
		if (!root) return;
		root.classList.toggle('swipe_yes', x > 10);
		root.classList.toggle('swipe_no', x < -10);
	}

	function clearBadge() {
		if (!root) return;
		root.classList.remove('swipe_yes', 'swipe_no');
	}

	function schedule(callback: () => void, delay: number) {
		const timer = setTimeout(() => {
			timers.delete(timer);
			callback();
		}, delay);
		timers.add(timer);
	}

	function revealCanvas(): HTMLCanvasElement | null {
		const canvas = document.createElement('canvas');
		try {
			return canvas.getContext('webgl2', { antialias: true, alpha: true }) ? canvas : null;
		} catch {
			return null;
		}
	}

	function releaseCanvas(canvas: HTMLCanvasElement) {
		canvas.remove();
		try {
			canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
		} catch {
			// The context is already gone.
		}
	}

	function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error('Reveal preparation timed out')),
				PREPARE_TIMEOUT_MS,
			);
			signal.addEventListener('abort', () => reject(signal.reason), { once: true });
			work.then(resolve, reject).finally(() => clearTimeout(timer));
		});
	}

	function overflowCue(node: HTMLElement) {
		const update = () =>
			node.classList.toggle('has-more', node.scrollHeight - node.scrollTop - node.clientHeight > 4);
		const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
		const mutation = new MutationObserver(update);
		node.addEventListener('scroll', update, { passive: true });
		resize?.observe(node);
		mutation.observe(node, { childList: true, subtree: true, characterData: true });
		update();
		return {
			destroy() {
				node.removeEventListener('scroll', update);
				resize?.disconnect();
				mutation.disconnect();
			},
		};
	}

	$effect.pre(() => {
		// A different card starts on its question face.
		void currentCardKey;
		turnController?.abort();
		isTopCardBack = false;
	});

	onDestroy(() => turnController?.abort());

	function reveal(el = topCardEl()) {
		return flipCard(el, 'forward');
	}

	function unreveal(el = topCardEl()) {
		return flipCard(el, 'reverse');
	}

	async function flipCard(el: HTMLElement | null, direction: 'forward' | 'reverse') {
		const showingAnswer = direction === 'forward';
		const s = el ? scratch.get(el) : undefined;
		if (
			!el ||
			!s ||
			s.isBack === showingAnswer ||
			el !== topCardEl() ||
			isClickAndSwiping ||
			turning ||
			s.dragging
		) {
			return;
		}

		warningOpen = false;
		const word = currentWord;
		if (showingAnswer && contextual && word && !hasFlipped(word.id)) {
			revealed.set(word.id, cardContext(word.id));
		}

		const showQuestion = !showingAnswer ? root?.querySelector('#show-question') : null;
		const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
		let method = reduced || pageTurn ? 'instant' : 'css';
		const canvas = pageTurn && !reduced ? revealCanvas() : null;
		if (canvas) {
			const controller = new AbortController();
			const { signal } = controller;
			turnController = controller;
			turning = true;
			el.dataset.turning = 'true';

			function checkActiveCard() {
				signal.throwIfAborted();
				if (el !== topCardEl() || word?.id !== currentWord?.id) {
					throw new Error('The review card changed during the page turn');
				}
			}

			try {
				const [{ snapshotFace }, { playPageTurn }] = await within(
					Promise.all([import('$lib/review/rasterize'), import('$lib/review/page-curl')]),
					signal,
				);
				checkActiveCard();
				const front = el.querySelector<HTMLElement>('.card-front');
				if (!front) throw new Error('Missing review card front');
				const snapshot = await within(snapshotFace(front), signal);
				checkActiveCard();

				if (showingAnswer) el.classList.add('is-back');
				canvas.className = 'page-turn-canvas';
				canvas.setAttribute('aria-hidden', 'true');
				el.append(canvas);
				await playPageTurn(canvas, snapshot, {
					width: el.clientWidth,
					height: el.clientHeight,
					signal,
					direction,
				});
				checkActiveCard();
				method = 'page-turn';
			} catch {
				method = 'instant';
			} finally {
				releaseCanvas(canvas);
				delete el.dataset.turning;
				turnController = undefined;
				turning = false;
			}
			if (signal.aborted) return;
		}

		if (el !== topCardEl() || word?.id !== currentWord?.id) {
			if (!s.isBack) el.classList.remove('is-back');
			return;
		}
		el.dataset.reveal = method;
		el.classList.toggle('is-back', showingAnswer);
		s.isBack = showingAnswer;
		isTopCardBack = showingAnswer;
		if (!showingAnswer) modalOpen = false;
		announcement = showingAnswer
			? `Answer revealed for ${word?.term ?? 'this card'}. Choose how well you remembered it.`
			: `Question shown again for ${word?.term ?? 'this card'}.`;

		await tick();
		const focused = document.activeElement;
		if (
			el === topCardEl() &&
			(!focused ||
				focused === document.body ||
				focused === el ||
				focused === showQuestion ||
				el.contains(focused))
		) {
			el.focus();
		}
	}

	function handleCardKeydown(event: KeyboardEvent, index: number) {
		if (index !== currentWordIndex || event.repeat || isClickAndSwiping) return;
		const el = event.currentTarget;
		if (!(el instanceof HTMLElement)) return;

		if (event.key === 'Enter' || event.key === ' ') {
			if (event.target === el) {
				event.preventDefault();
				if (isTopCardBack) void unreveal(el);
				else void reveal(el);
			}
			return;
		}

		const option = answerOptions.find(({ shortcut }) => shortcut === event.key);
		if (option && scratch.get(el)?.isBack) {
			event.preventDefault();
			programmaticSwipe(option.isYes, option.decision, true);
		}
	}

	function attachDrag(el: HTMLElement) {
		scratch.set(el, {
			x: 0,
			y: 0,
			rot: 0,
			down: false,
			startX: 0,
			startY: 0,
			pointerId: -1,
			isBack: false, // start face-up (front)
			dragging: false,
			moveHist: [],
		});

		// 以最近 120ms 的軌跡估算速度（px/ms）
		function velocityOf(hist: { x: number; y: number; t: number }[]) {
			if (hist.length < 2) {
				return { vx: 0, vy: 0 };
			}

			const first = hist[0];
			const last = hist[hist.length - 1];
			const dt = Math.max(1, last.t - first.t);
			return { vx: (last.x - first.x) / dt, vy: (last.y - first.y) / dt };
		}

		function onDown(e: PointerEvent) {
			const s = scratch.get(el)!;
			if (s.down || e.button !== 0) return;
			if (
				answerDisabled ||
				!canAnswerCard(el === topCardEl(), s.isBack, isClickAndSwiping || turning)
			) {
				return;
			}

			s.down = true;
			s.pointerId = e.pointerId;
			s.startX = e.clientX;
			s.startY = e.clientY;
			s.moveHist = [{ x: 0, y: 0, t: performance.now() }];
		}

		function onMove(e: PointerEvent) {
			const s = scratch.get(el)!;
			if (!s.down || s.pointerId !== e.pointerId) return;
			const dx = e.clientX - s.startX;
			const dy = e.clientY - s.startY;
			if (!s.dragging) {
				const selection = window.getSelection();
				if (
					answerDisabled ||
					!canAnswerCard(el === topCardEl(), s.isBack, isClickAndSwiping || turning) ||
					(selection && !selection.isCollapsed) ||
					(Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx))
				) {
					cancelDrag();
					return;
				}
				if (Math.abs(dx) <= 10 || Math.abs(dx) <= 1.5 * Math.abs(dy)) return;

				el.setPointerCapture(e.pointerId);
				s.dragging = true;
				el.classList.add('moving');
			}

			s.x = dx;
			s.y = dy;
			s.rot = s.x * 0.03 * (s.y / 80);

			// 記錄移動歷史（僅保留最近 ~120ms）
			const now = performance.now();
			s.moveHist.push({ x: s.x, y: s.y, t: now });
			while (s.moveHist.length > 2 && s.moveHist[0].t < now - 120) {
				s.moveHist.shift();
			}

			// Only reflect swipe UI on the back side
			el.style.transform = `translate(${s.x}px, ${s.y}px) rotate(${s.rot}deg)`;
			swipeX = s.x;
			setBadge(s.x);
		}

		function flyOutAndRemove(directionX: number, y: number, speedX?: number) {
			const s = scratch.get(el)!;
			const moveOutWidth = document.body.clientWidth * 1.2;
			const toX =
				directionX > 0
					? Math.max(Math.abs(s.x), moveOutWidth)
					: -Math.max(Math.abs(s.x), moveOutWidth);
			const toY = y >= 0 ? Math.abs(y) * MOVE_OUT_MULT : -Math.abs(y) * MOVE_OUT_MULT;

			el.classList.remove('moving');
			// 速度越快，時間越短（180~380ms）
			const absV = Math.abs(speedX ?? 0);
			const duration = speedX ? _clamp(Math.round(280 / absV), 180, 380) : 250;
			el.style.transition = `transform ${duration}ms ease-out`;
			el.style.transform = `translate(${toX}px, ${toY}px) rotate(${s.rot}deg)`;
			el.dataset.removed = '1';
			swipeX = 0;
			isTopCardBack = false; // reset state

			updateFinishedCard(directionX > 0 ? 'yes' : 'no');

			setTimeout(() => {
				el.style.transition = '';
				clearBadge();
				updateLayoutStack();
			}, duration);
		}

		function snapBack() {
			el.classList.remove('moving');
			el.style.transition = 'transform 0.25s ease';
			el.style.transform = '';
			setTimeout(() => {
				el.style.transition = '';
				clearBadge();
			}, 260);
			const s = scratch.get(el)!;
			s.x = 0;
			s.y = 0;
			s.rot = 0;
			swipeX = 0;
		}

		function onUp(e: PointerEvent) {
			const s = scratch.get(el)!;
			if (!s.down || s.pointerId !== e.pointerId) return;
			s.down = false;
			s.pointerId = -1;
			if (!s.dragging) return;
			s.dragging = false;
			if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
			const selection = window.getSelection();
			if (
				answerDisabled ||
				!canAnswerCard(el === topCardEl(), s.isBack, isClickAndSwiping || turning) ||
				// A text selection that began during the drag belongs to the browser, not to a rating.
				(selection && !selection.isCollapsed && el.contains(selection.anchorNode))
			) {
				snapBack();
				return;
			}
			// decide: 距離或速度達門檻就飛出
			const { vx } = velocityOf(s.moveHist);
			const fast = Math.abs(vx) > VELOCITY_THRESHOLD;
			if (Math.abs(s.x) >= THRESHOLD || fast) {
				flyOutAndRemove(fast ? vx : s.x, s.y, fast ? vx : undefined);
			} else {
				snapBack();
			}
		}

		function cancelDrag(event?: Event) {
			const s = scratch.get(el);
			if (!s?.down) return;
			if (event && 'pointerId' in event && event.pointerId !== s.pointerId) return;
			// Touch can transfer implicit capture from a child to the card.
			if (event?.type === 'lostpointercapture' && event.target !== el) return;
			s.down = false;
			const pointerId = s.pointerId;
			s.pointerId = -1;
			if (!s.dragging) return;
			s.dragging = false;
			if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
			snapBack();
		}

		function onLeave(event: PointerEvent) {
			if (!scratch.get(el)?.dragging) cancelDrag(event);
		}

		el.addEventListener('pointerdown', onDown);
		el.addEventListener('pointermove', onMove);
		el.addEventListener('pointerup', onUp);
		el.addEventListener('pointerleave', onLeave);
		el.addEventListener('pointercancel', cancelDrag);
		el.addEventListener('lostpointercapture', cancelDrag);
		window.addEventListener('blur', cancelDrag);

		return () => {
			el.removeEventListener('pointerdown', onDown);
			el.removeEventListener('pointermove', onMove);
			el.removeEventListener('pointerup', onUp);
			el.removeEventListener('pointercancel', cancelDrag);
			el.removeEventListener('lostpointercapture', cancelDrag);
			el.removeEventListener('pointerleave', onLeave);
			window.removeEventListener('blur', cancelDrag);
			scratch.delete(el);
		};
	}

	function programmaticSwipe(
		isYes: boolean,
		decision: ReviewDecision,
		focusNextCard = false
	) {
		const el = topCardEl();
		const s = el ? scratch.get(el) : undefined;
		if (
			answerDisabled ||
			!el ||
			!s ||
			s.dragging ||
			!canAnswerCard(true, s.isBack, isClickAndSwiping || turning)
		) {
			return;
		}

		isClickAndSwiping = true;
		el.classList.add('click-and-swiping');

		s.x = isYes ? 200 : -200;
		s.y = -80;
		isTopCardBack = false; // reset state

		updateFinishedCard(decision);

		requestAnimationFrame(() => {
			const moveOutWidth = document.body.clientWidth * 1.2 * (isYes ? 1 : -1);
			el.style.transform = `translate(${moveOutWidth}px, -120px) rotate(${s.rot}deg)`;
			el.dataset.removed = '1';

			schedule(() => {
				el.classList.remove('click-and-swiping'); // clean up
				el.style.transition = '';
				clearBadge();
				updateLayoutStack();
			}, 300);

			if (focusNextCard) {
				requestAnimationFrame(() => topCardEl()?.focus());
			}
		});

		schedule(() => {
			isClickAndSwiping = false;
		}, 1000);
	}

	function updateFinishedCard(decision: ReviewDecision) {
		if (!currentWord) {
			return; // safety guard
		}
		const answeredCard = currentWord;
		currentWordIndex += 1;
		onAnswer?.({ cardId: answeredCard.id, decision });
		const label =
			answerOptions.find((option) => option.decision === decision)?.label ?? decision;
		announcement = `${label}. ${answeredCard.term} completed.`;
		if (currentWordIndex === wordList.length && !completionEmitted) {
			completionEmitted = true;
			onComplete?.();
		}
	}

	type FrontFace = {
		title: string;
		lessonDate: string | null;
		chips: string[];
		tags: string[];
		phonics?: string;
	};
	type BackFace = {
		title: string;
		subtitle?: string;
		head?: string;
		lessonDate: string | null;
		example: string | null;
		syns: string[];
		ants: string[];
		supplementary?: string;
	};

	function displayedPartOfSpeech(c: StudyCard): string | null {
		return c.part_of_speech === 'other' && c.part_of_speech_detail
			? c.part_of_speech_detail
			: c.part_of_speech;
	}

	// Compute what to show on each face from a Card + direction + mode
	function faceFront(c: StudyCard, dir: StudyDirection): FrontFace {
		const partOfSpeech = displayedPartOfSpeech(c);
		if (dir === 'EN_ZH') {
			return {
				title: c.term,
				lessonDate: c.privateContext?.learned_on
					? new Date(c.privateContext?.learned_on).toLocaleDateString('zh-TW')
					: null,
				chips: [partOfSpeech, ...(c.privateContext?.note?.split(/,\s*/g) ?? [])].filter(
					(value): value is string => Boolean(value)
				),
				tags: (c.privateContext?.tags ?? []).map((tag) => tag.display_name),
				phonics: c.pronunciation ?? c.reading ?? c.romanization ?? undefined,
			};
		} else {
			return {
				title: c.meaning || '—',
				lessonDate: c.privateContext?.learned_on
					? new Date(c.privateContext?.learned_on).toLocaleDateString('zh-TW')
					: null,
				chips: [partOfSpeech, ...(c.privateContext?.note?.split(/,\s*/g) ?? [])].filter(
					(value): value is string => Boolean(value)
				),
				tags: (c.privateContext?.tags ?? []).map((tag) => tag.display_name),
				phonics: undefined,
			};
		}
	}

	function faceBack(c: StudyCard, dir: StudyDirection): BackFace {
		if (dir === 'EN_ZH') {
			return {
				title: c.meaning || '—',
				subtitle: c.target_language_definition ?? undefined,
				lessonDate: c.privateContext?.learned_on
					? new Date(c.privateContext?.learned_on).toLocaleDateString('zh-TW')
					: null,
				example: c.example_sentence,
				syns: c.synonyms,
				ants: c.antonyms,
				supplementary: c.privateContext?.supplementary_note ?? undefined,
			};
		} else {
			return {
				title: c.term,
				subtitle: c.target_language_definition ?? undefined,
				head: c.pronunciation ?? c.reading ?? c.romanization ?? undefined,
				lessonDate: c.privateContext?.learned_on
					? new Date(c.privateContext?.learned_on).toLocaleDateString('zh-TW')
					: null,
				example: c.example_sentence,
				syns: c.synonyms,
				ants: c.antonyms,
				supplementary: c.privateContext?.supplementary_note ?? undefined,
			};
		}
	}

	// https://github.com/sveltejs/svelte/issues/15975
	function listen(node: Node, { name, handler }: { name: string; handler: EventListener }) {
		node.addEventListener(name, handler);
		return { destroy: () => node.removeEventListener(name, handler) };
	}

	function openInfoModal(b: BackFace) {
		if (!b.supplementary) {
			return;
		}

		modalContent = b.supplementary;
		modalOpen = true;
	}

	$effect(() => {
		if (!cardsWrap) {
			return;
		}
		// Re-attach drag handling when a card node is replaced.
		void cardKeys;

		const els = Array.from(cardsWrap.querySelectorAll<HTMLElement>('.swipe--card'));
		const cleanups = els.map((el) => attachDrag(el));
		updateLayoutStack();

		return () => {
			cleanups.forEach((cleanup) => cleanup());
			for (const timer of timers) clearTimeout(timer);
			timers.clear();
		};
	});
</script>

<!-- Any click that bubbles to window closes the warning, even before Bits UI registers
     its outside listeners. The trigger and panel stop their clicks from bubbling. -->
<svelte:window onclick={() => (warningOpen = false)} />

<div class="swipe" bind:this={root}>
	<p class="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
	{#if !hasCards}
		<div class="mt-10 flex flex-col items-center gap-3">
			<Icon
				icon="solar:cat-bold-duotone"
				width="120px"
				height="120px"
				class="text-slate-400"
			/>
			<span class="ml-2 text-center font-[Contrail_One] text-3xl text-slate-500">
				We don't have any cards for you today.
			</span>
		</div>
	{:else if isEnded}
		<div class="mt-10 flex flex-col items-center gap-3">
			<Icon
				icon="solar:confetti-bold-duotone"
				width="120px"
				height="120px"
				class="text-slate-400"
			/>
			<span class="ml-2 text-center font-[Contrail_One] text-3xl text-slate-500">
				You have reviewed all cards.
			</span>
		</div>
	{:else}
		<div class="review-guidance sr-only" id="review-guidance">
			{isTopCardBack
				? 'Choose how well you remembered it with the rating buttons, keys 1 through 4, or a swipe. To see the question again, use the Show question button, or press Enter or Space on the card.'
				: 'Reveal the answer with the Reveal meaning button, or press Enter or Space on the card.'}
		</div>

		<div class="swipe--status">
			<span class="icon no" style="opacity:{noOpacity}">
				<Icon
					icon="solar:close-square-outline"
					class={noOpacity === 1 ? 'text-rose-500' : ''}
				/>
			</span>
			<span class="icon yes" style="opacity:{yesOpacity}">
				<Icon
					icon="solar:check-square-outline"
					class={yesOpacity === 1 ? 'text-emerald-500' : ''}
				/>
			</span>
		</div>

		{#snippet labels(f: FrontFace)}
			{#if f.chips?.length}
				<div class="chips">
					{#each f.chips as chip, idx (idx)}
						<span
							class={classNames('chip', idx === 0 ? 'bg-orange-200' : 'bg-gray-100')}
							>{chip}</span
						>
					{/each}
				</div>
			{/if}
			{#if f.tags?.length}
				<div class="chips mt-2">
					{#each f.tags as tag, idx (idx)}
						<span class={classNames('chip', 'bg-gray-100')}>{tag}</span>
					{/each}
				</div>
			{/if}
		{/snippet}

		<div class="swipe--cards" bind:this={cardsWrap}>
			{#each wordList as c, i (`${c.id ?? 'no-id'}-${i}`)}
				{@const { context, state, reason } = cardContext(c.id)}
				{@const faces = contextual ? contextFaces(c, context) : null}
				{@const readyScene = state === 'ready' && faces && !faces.savedExample &&
					(context?.source === 'generated' || context?.source === 'cached')
					? context
					: null}
				{@const credit = readyScene ? faces?.credit : null}
				{@const direction = contextual ? 'EN_ZH' : studyDirection}
				{@const f = faceFront(c, direction)}
				{@const b = faceBack(c, direction)}
				{@const description = contextual
					? `review-guidance review-face-${i}-${isTopCardBack ? 'back' : 'front'}`
					: 'review-guidance'}
				<!-- The focused card supports reveal and rating shortcuts. -->
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="swipe--card rounded-2xl"
					role="group"
					aria-roledescription="card"
					tabindex={i === currentWordIndex ? 0 : -1}
					aria-label={`${isTopCardBack && i === currentWordIndex ? 'Answer' : 'Question'} card for ${f.title}`}
					aria-describedby={i === currentWordIndex ? description : undefined}
					aria-keyshortcuts={i === currentWordIndex
						? isTopCardBack ? 'Enter Space 1 2 3 4' : 'Enter Space'
						: undefined}
					aria-hidden={i !== currentWordIndex}
					onkeydown={(event) => handleCardKeydown(event, i)}
				>
					<!-- 3D flip container -->
					<div class="card-inner">
						<!-- FRONT -->
						<div
							id={contextual ? `review-face-${i}-front` : undefined}
							class="card-face card-front bg-white p-2 pb-10"
							use:overflowCue
						>
							{#if !contextual}{@render labels(f)}{/if}
							{#if faces}
								<ContextFace lines={faces.front} {credit} />
							{:else}
								<h2 class="headline">{f.title}</h2>
								{#if f.phonics}<div class="hint">{f.phonics}</div>{/if}
							{/if}
							{#if contextual && state === 'loading' && (!faces || faces.savedExample)}
								<div class="text-center text-xs text-slate-600" role="status">
									<span aria-hidden="true" class="mr-1 inline-block size-3 rounded-full border-2 border-slate-300 border-t-slate-600 motion-safe:animate-spin"></span>Preparing a new scene…
								</div>
							{:else if readyScene}
								<p class="max-w-full text-center text-xs text-slate-600 [overflow-wrap:anywhere]">
									AI-generated{readyScene.generated_on ? ' · ' + new Date(readyScene.generated_on + 'T00:00:00').toLocaleDateString('zh-TW') : ''}
									{#if credit}<span class="block">{credit}</span>{/if}
								</p>
							{:else if contextual && state === 'fallback' && reason && i === currentWordIndex && !isTopCardBack}
								<Popover.Root bind:open={warningOpen}>
									<Popover.Trigger
										aria-label="AI example warning"
										aria-describedby={warningOpen ? warningDescriptionId : undefined}
										class="mx-auto grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-[#b46b39] hover:bg-amber-50"
										onpointerdown={(e) => e.stopPropagation()}
										onclick={(e) => e.stopPropagation()}
									>
										<Icon icon="solar:danger-triangle-bold" width="25px" height="25px" />
									</Popover.Trigger>
									<Popover.Portal>
										<Popover.Content
											role="dialog"
											aria-label="AI example warning"
											side="top"
											sideOffset={4}
											collisionPadding={12}
											trapFocus={false}
											onOpenAutoFocus={(e) => e.preventDefault()}
											onpointerdown={(e) => e.stopPropagation()}
											onclick={(e) => e.stopPropagation()}
											class="z-[200] max-w-64 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-800 shadow-lg"
										>
											<span id={warningDescriptionId}>
												{reason === 'dialogue_quota_exceeded'
													? "Today's AI example limit has been reached."
													: "Couldn't create an AI example for this card."}
												{faces?.savedExample ? 'Showing your saved example instead.' : 'Showing the term instead.'}
											</span>
										</Popover.Content>
									</Popover.Portal>
								</Popover.Root>
							{/if}
							{#if !contextual && f.lessonDate}
								<div class="lesson-date chip bg-gray-100">{f.lessonDate}</div>
							{/if}
						</div>

						<!-- BACK -->
						<div
							id={contextual ? `review-face-${i}-back` : undefined}
							class="card-face card-back bg-slate-300 px-4 py-10"
							use:overflowCue
							class:dated-contextual-back={contextual && b.lessonDate}
						>
							{#if b.supplementary}
								<button
									class={classNames(
										'info-btn',
										'absolute',
										'top-2',
										'right-2',
										'cursor-pointer',
										'p-2',
										'rounded-full',
										'text-amber-700',
										'hover:bg-slate-400/50',
										'active:bg-slate-400/70',
										'transition'
									)}
									title="More info"
									use:listen={{
										name: 'click',
										handler: (e) => {
											e.stopPropagation();
											openInfoModal(b);
										},
									}}
									use:listen={{
										name: 'pointerdown',
										handler: (e) => e.stopPropagation(),
									}}
									aria-label="Open supplementary info"
									tabindex={i === currentWordIndex && isTopCardBack ? 0 : -1}
								>
									<Icon icon="solar:info-circle-bold" width="25px" height="25px" />
								</button>
							{/if}

							{#snippet backContent()}
								{#if contextual}
									{@render labels(f)}
									<header class="text-center font-sans text-base [overflow-wrap:anywhere]">
										{c.term}
										<h2 class="headline">{b.title}</h2>
									</header>
								{:else}
									<h2 class="headline">{b.title}</h2>
								{/if}
								{#if contextual && f.phonics}<div class="ipa">{f.phonics}</div>
								{:else if b.head}<div class="ipa">{b.head}</div>{/if}
								{#if b.subtitle}<div class="subtitle">{b.subtitle}</div>{/if}
								{#if b.example}<p class="example">{b.example}</p>{/if}
								<div class="rows">
									{#if b.syns.length}
										<div class="row">
											<span>Syn</span>
											{#each b.syns as s, idx (idx)}<span class="pill">{s}</span>{/each}
										</div>
									{/if}
									{#if b.ants.length}
										<div class="row">
											<span>Ant</span>
											{#each b.ants as a, idx (idx)}<span class="pill">{a}</span>{/each}
										</div>
									{/if}
								</div>
							{/snippet}
							{#if contextual && b.lessonDate}
								<div class="back-content" use:overflowCue>{@render backContent()}</div>
							{:else}
								{@render backContent()}
							{/if}
							{#if b.lessonDate}
								<div class="lesson-date chip bg-gray-100">{b.lessonDate}</div>
							{/if}
						</div>
					</div>
				</div>
			{/each}
		</div>
	{/if}

	{#if hasCards && !isEnded}
		<div class="swipe--buttons" aria-label="Review answer">
			{#if isTopCardBack}
				{#each answerOptions as option (option.decision)}
					<button
						id={option.decision.replace('_', '-')}
						class:positive={option.isYes}
						onclick={() => programmaticSwipe(option.isYes, option.decision, true)}
						disabled={answerDisabled || isClickAndSwiping || turning}
						aria-label={option.label}
					>
						<Icon icon={option.icon} width="26px" height="26px" aria-hidden="true" />
						<span>{option.label}</span>
						<kbd>{option.shortcut}</kbd>
					</button>
				{/each}
				<button
					type="button"
					id="show-question"
					disabled={isClickAndSwiping || turning}
					onclick={() => void unreveal()}
				>
					Show question
				</button>
			{:else}
				<button
					type="button"
					id="reveal-meaning"
					disabled={isClickAndSwiping || turning}
					onclick={() => void reveal()}
				>
					Reveal meaning
				</button>
			{/if}
		</div>
	{/if}
</div>

<Modal open={modalOpen} title="More Info" handleClose={() => (modalOpen = false)}>
	{#snippet ModalBody()}
		<div class="text-sm leading-relaxed whitespace-pre-wrap">
			{modalContent}
		</div>
	{/snippet}
</Modal>

<style>
	*,
	*::before,
	*::after {
		box-sizing: border-box;
	}
	.swipe {
		width: 100%;
		min-height: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
		position: relative;
		overflow: hidden;
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
	.swipe--status {
		position: absolute;
		top: 50%;
		display: flex;
		justify-content: space-around;
		margin-top: -30px;
		z-index: 100;
		width: 100%;
		text-align: center;
		pointer-events: none;
	}
	.swipe--status .icon {
		font-size: 150px;
		transform: scale(0.3);
		transition: all 0.2s;
	}
	.swipe--cards {
		min-height: 0;
		flex: 1;
		margin-top: 8px;
		display: flex;
		position: relative;
		justify-content: center;
		align-items: flex-start;
	}

	.swipe--card {
		display: inline-block;
		width: 90vw;
		max-width: 400px;
		height: 100%;
		position: absolute;
		transform-origin: top center;
		overflow: hidden;
		will-change: transform;
		touch-action: pan-y;
		backface-visibility: hidden;
		contain: layout paint;
		outline: none;
	}
	.swipe--card:focus-visible {
		box-shadow:
			0 0 0 4px #dbeafe,
			0 0 0 7px #2563eb;
	}
	/* 3D flip scaffolding */
	.swipe--card .card-inner {
		position: relative;
		width: 100%;
		height: 100%;
		transform-style: preserve-3d;
		transition: transform 0.35s ease;
		will-change: transform;
	}
	:global(.swipe--card.is-back) .card-inner {
		transform: rotateY(180deg);
	}

	:global(.swipe--card[data-turning]) .card-inner,
	:global(.swipe--card[data-reveal='instant']) .card-inner,
	:global(.swipe--card[data-reveal='page-turn']) .card-inner {
		transition: none;
	}

	.swipe--card > :global(.page-turn-canvas) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		z-index: 1;
		pointer-events: none;
	}

	.card-face {
		position: absolute;
		inset: 0;
		display: flex;
		gap: 8px;
		flex-direction: column;
		align-items: center;
		backface-visibility: hidden;
		border-radius: 8px;
		overflow-x: hidden;
		overflow-y: auto;
		overscroll-behavior: contain;
		user-select: text;
	}

	.card-face,
	.back-content {
		touch-action: pan-y;
	}

	/* Show a soft fade only while more content is scrolled out below. */
	.card-front {
		--cue-bg: #fff;
	}
	.card-back {
		--cue-bg: #cbd5e1;
	}
	.card-front:global(.has-more)::after,
	.back-content:global(.has-more)::after,
	.card-back:global(.has-more)::after {
		content: '';
		position: sticky;
		bottom: 0;
		display: block;
		flex: 0 0 auto;
		width: 100%;
		height: 28px;
		margin-top: -28px;
		pointer-events: none;
		background: linear-gradient(to bottom, transparent, var(--cue-bg));
	}

	.dated-contextual-back:global(.has-more)::after {
		display: none;
	}

	:global(.swipe--card[data-turning]) .card-face {
		pointer-events: none;
		user-select: none;
	}

	.card-front .q {
		margin-top: 24px;
		font-size: 28px;
		padding: 0 16px;
		pointer-events: none;
	}
	.card-back .a {
		margin-top: 24px;
		font-size: 20px;
		padding: 0 16px;
		pointer-events: none;
	}

	.card-back {
		transform: rotateY(180deg);
	}

	.headline {
		margin-top: 16px;
		font-size: clamp(1.5rem, 6vw, 1.9rem);
		text-align: center;
		overflow-wrap: anywhere;
	}
	.subtitle {
		margin-top: 6px;
		font-size: 15px;
		opacity: 0.7;
		text-align: center;
		overflow-wrap: anywhere;
	}
	.hint {
		margin-top: 10px;
		font-size: 16px;
		opacity: 0.8;
		text-align: center;
	}
	.lesson-date {
		position: absolute;
		bottom: 10px;
		left: 10px;
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.dated-contextual-back {
		overflow: hidden;
	}
	.back-content {
		width: 100%;
		overflow-y: auto;
		overscroll-behavior: contain;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: inherit;
	}
	.back-content > :global(*) {
		flex-shrink: 0;
	}
	.chips {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		align-self: flex-start;
	}
	.chip {
		font-size: 12px;
		padding: 2px 6px;
		border-radius: 999px;
	}
	.ipa {
		margin-top: 8px;
		font-size: 16px;
		opacity: 0.9;
		text-align: center;
	}
	.example {
		margin: 14px 16px;
		font-size: 16px;
		line-height: 1.4;
		white-space: pre-line;
		overflow-wrap: anywhere;
	}
	.rows {
		margin: 10px 12px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.row > span:first-child {
		font-size: 12px;
		opacity: 0.6;
	}
	.pill {
		font-size: 12px;
		padding: 2px 6px;
		border-radius: 999px;
		background: #f3f4f6;
	}

	:global(.swipe--card.moving) {
		transition: none;
		cursor: grabbing;
	}
	:global(.swipe--card.click-and-swiping) {
		transition: transform 0.3s ease-in-out;
	}

	.swipe--buttons {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 8px;
		padding-top: 20px;
		width: min(100%, 520px);
		margin-inline: auto;
	}
	.swipe--buttons button {
		cursor: pointer;
		min-width: 0;
		min-height: 64px;
		padding: 8px 6px;
		border: 1px solid #fecdd3;
		border-radius: 14px;
		background: #fff1f2;
		color: #9f1239;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		flex-wrap: wrap;
		font-size: 0.8rem;
		font-weight: 700;
		transition:
			transform 150ms ease,
			background-color 150ms ease,
			border-color 150ms ease;
	}
	.swipe--buttons #reveal-meaning,
	.swipe--buttons #show-question {
		grid-column: 1 / -1;
		border-color: #bfdbfe;
		background: #eff6ff;
		color: #1e40af;
	}
	.swipe--buttons #show-question {
		min-height: 44px;
	}
	.swipe--buttons button.positive {
		border-color: #a7f3d0;
		background: #ecfdf5;
		color: #047857;
	}
	.swipe--buttons kbd {
		min-width: 1.25rem;
		padding: 1px 4px;
		border: 1px solid currentColor;
		border-radius: 5px;
		font: inherit;
		font-size: 0.65rem;
		opacity: 0.65;
	}
	.swipe--buttons button:hover {
		transform: translateY(-1px);
	}
	.swipe--buttons button:active {
		transform: translateY(0);
	}
	.swipe--buttons button:focus-visible {
		outline: 2px solid #0ea5e9; /* sky-500 */
		outline-offset: 2px;
	}

	.swipe--buttons button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	@media (max-width: 420px) {
		.swipe {
			padding-block: 24px;
		}
		.swipe--buttons button {
			min-height: 58px;
			flex-direction: column;
			gap: 1px;
		}
		.swipe--buttons kbd {
			display: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.swipe--card .card-inner {
			transition: none;
		}
		:global(.swipe--card.click-and-swiping),
		.swipe--buttons button {
			transition-duration: 1ms;
		}
	}
</style>

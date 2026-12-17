/**
 * Gemeinsame Reihenfolge der Einblend-Animationen der Übersicht: Zahlen und
 * Diagrammbalken starten nacheinander in Lesereihenfolge und überlappen.
 */

/** Abstand, mit dem die Elemente nacheinander starten. */
const STAGGER_MS = 110;
/** Frühester Start des nächsten Elements, geteilt von allen. */
let nextStart = 0;

/**
 * Reiht ein Element hinter das vorige ein: wie lange es noch warten muss.
 *
 * @returns {number}
 */
export function queueRevealDelay() {
	const now = performance.now();
	const start = Math.max(now, nextStart);
	nextStart = start + STAGGER_MS;
	return start - now;
}

/** @type {Map<Element, (delay: number) => void>} */
const waiting = new Map();
/** @type {IntersectionObserver | null} */
let observer = null;

/**
 * Ein Beobachter für alle: was im selben Moment ins Bild kommt, reiht er nach
 * der Position im Dokument ein. Eigene Beobachter je Element melden in keiner
 * verlässlichen Reihenfolge.
 */
function sharedObserver() {
	observer ??= new IntersectionObserver((entries) => {
		const targets = entries
			.filter((entry) => entry.isIntersecting)
			.map((entry) => entry.target)
			.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
		for (const target of targets) {
			const onVisible = waiting.get(target);
			waiting.delete(target);
			observer?.unobserve(target);
			onVisible?.(queueRevealDelay());
		}
	});
	return observer;
}

/**
 * Ruft `onVisible` einmal mit der Wartezeit in der Reihe auf, sobald das
 * Element ins Bild kommt.
 *
 * @param {(delay: number) => void} onVisible
 * @returns {import('svelte/attachments').Attachment<HTMLElement>}
 */
export function whenVisible(onVisible) {
	return (node) => {
		waiting.set(node, onVisible);
		sharedObserver().observe(node);
		return () => {
			waiting.delete(node);
			observer?.unobserve(node);
		};
	};
}

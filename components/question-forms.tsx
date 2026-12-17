"use client";

import { useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, GripVerticalIcon } from "lucide-react";
import { SvgImage } from "@/components/artifacts/svg-image";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { cn } from "@/lib/utils";
import { regionBox, svgViewBox, type FigureRegion, type QuizOption } from "@/src/core";

/**
 * The building blocks of the check forms (P9): a figure, points on a figure, picture cards, an order list.
 * They hold no grading and no answer state; the dock owns both and passes them in, so any combination
 * of figure, regions, option pictures and order rides the one answer path.
 */

/** An option as the forms see it: the dock's shown option plus the picture fields of the call. */
export interface FormOption extends QuizOption {
	figure?: string;
	region?: FigureRegion;
}

export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const letterOf = (i: number) => LETTERS[i] ?? String(i + 1);

const isSvg = (src: string) => /^\s*<svg[\s>]/i.test(src);

/** A small hand-drawn picture on a white card (dark strokes read in both themes). Data-URI image: no model SVG in the DOM. */
export function QuestionFigure({ svg }: { svg: string }) {
	const vb = svgViewBox(svg);
	const width = Math.round(Math.min(560, Math.max(160, vb?.w ?? 360)));
	return (
		<div data-testid="question-figure" className="mb-3 flex justify-center">
			<div className="w-fit max-w-full overflow-hidden rounded-lg bg-white p-2">
				<SvgImage svg={svg} width={width} className="block h-auto max-w-full" />
			</div>
		</div>
	);
}

/** The figure with a clickable area per option, laid over it by percentages of its viewBox. Mouse path only: the option list
 *  below carries the same lettered choices for the keyboard and screen readers. */
export function PointFigure({
	svg,
	options,
	selected,
	onPick,
	disabled,
}: {
	svg: string;
	options: readonly FormOption[];
	selected: ReadonlySet<number>;
	onPick: (index: number) => void;
	disabled?: boolean;
}) {
	const vb = svgViewBox(svg);
	const width = Math.round(Math.min(560, Math.max(160, vb?.w ?? 360)));
	return (
		<div data-testid="point-figure" className="mb-3 flex justify-center">
			<div className="relative w-fit max-w-full rounded-lg bg-white p-2">
				<div className="relative">
					<SvgImage svg={svg} width={width} className="block h-auto max-w-full select-none" />
					{vb &&
						options.map((o, i) => {
							if (!o.region) return null;
							const box = regionBox(o.region, vb);
							const on = selected.has(i);
							return (
								<button
									key={o.value}
									type="button"
									tabIndex={-1}
									disabled={disabled}
									aria-label={`${letterOf(i)}: ${o.label}`}
									aria-pressed={on}
									data-region={i}
									onClick={() => onPick(i)}
									style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` }}
									className={cn(
										"group absolute border-2 transition-colors",
										o.region.shape === "circle" ? "rounded-full" : "rounded-md",
										// The picture sits on a white card in the dark app: fixed sky tones read there, theme "primary" (light) would vanish.
											on ? "border-sky-600 bg-sky-500/30" : "border-dashed border-sky-700/70 bg-sky-500/10 hover:border-solid hover:border-sky-600 hover:bg-sky-500/20",
									)}
								>
									<span
										className={cn(
											"absolute -top-2.5 -left-2.5 flex size-5 items-center justify-center rounded-full text-[11px] font-semibold leading-none",
											on ? "bg-sky-600 text-white" : "bg-neutral-800 text-white",
										)}
									>
										{letterOf(i)}
									</span>
								</button>
							);
						})}
				</div>
			</div>
		</div>
	);
}

/** Point mode's answer list: the figure is the answer surface, so the options shrink to one row of letter chips (the same letters as the
 *  badges on the figure). Each chip is a radio row for the dock's keyboard walk and names its option for screen readers and on hover. */
export function PointChips({
	options,
	selected,
	multi,
	kbdIdx,
	onPick,
}: {
	options: readonly FormOption[];
	selected: ReadonlySet<number>;
	multi: boolean;
	kbdIdx: number | null;
	onPick: (index: number) => void;
}) {
	return (
		<div data-testid="point-chips" className="flex flex-wrap items-center justify-center gap-2" role={multi ? "group" : "radiogroup"}>
			{options.map((o, i) => {
				const on = selected.has(i);
				return (
					<button
						key={o.value}
						type="button"
						role={multi ? "checkbox" : "radio"}
						aria-checked={on}
						aria-label={`${letterOf(i)}: ${o.label}`}
						title={o.label}
						data-kbdrow={i}
						data-chip={i}
						onClick={() => onPick(i)}
						className={cn(
							"flex size-9 items-center justify-center rounded-full border text-sm font-semibold outline-none transition-colors",
							on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent/60",
							i === kbdIdx && !on && "ring-1 ring-border bg-accent/40",
						)}
					>
						{letterOf(i)}
					</button>
				);
			})}
		</div>
	);
}

/** An option's own picture: svg drawn as an image, anything else is mermaid through the same renderer the chat uses. */
export function OptionFigure({ src, className }: { src: string; className?: string }) {
	if (isSvg(src)) {
		return (
			<div data-testid="option-figure" className={cn("flex items-center justify-center rounded-md bg-white p-1.5", className)}>
				<SvgImage svg={src} className="block h-28 w-auto max-w-full object-contain" />
			</div>
		);
	}
	return (
		<div data-testid="option-figure" className={cn("overflow-hidden rounded-md", className)}>
			<ToolContentResponse>{"```mermaid\n" + src.trim() + "\n```"}</ToolContentResponse>
		</div>
	);
}

/** Picture options: a grid of cards, two to a row, the label under the picture. A card is one answer row (data-kbdrow) for the dock's keyboard walk. */
export function PictureCards({
	options,
	selected,
	multi,
	kbdIdx,
	onPick,
}: {
	options: readonly FormOption[];
	selected: ReadonlySet<number>;
	multi: boolean;
	kbdIdx: number | null;
	onPick: (index: number) => void;
}) {
	return (
		<div data-testid="picture-cards" className="grid grid-cols-2 gap-2" role={multi ? "group" : "radiogroup"}>
			{options.map((o, i) => {
				const on = selected.has(i);
				return (
					// A div, not a button: a mermaid card can carry its own retry button, and buttons never nest.
					<div
						key={o.value}
						role={multi ? "checkbox" : "radio"}
						aria-checked={on}
						data-kbdrow={i}
						data-card={i}
						onClick={() => onPick(i)}
						className={cn(
							"flex cursor-pointer flex-col gap-1.5 rounded-lg border p-2 text-left text-sm outline-none transition-colors",
							on ? "border-primary bg-accent" : "hover:bg-accent/50",
							i === kbdIdx && !on && "ring-1 ring-border bg-accent/40",
						)}
					>
						{o.figure && <OptionFigure src={o.figure} />}
						<span className="flex items-start gap-2">
							<span className={cn("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold", on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
								{letterOf(i)}
							</span>
							<span className="min-w-0">
								<ToolContentResponse>{o.label}</ToolContentResponse>
							</span>
						</span>
					</div>
				);
			})}
		</div>
	);
}

/**
 * The order list. `order` is the row sequence now, as indices into `options` (their shown order, which fixes each row's letter).
 * Moved by drag, by the arrow buttons, or by keyboard (the dock's walk: Space picks a row up, Up/Down move it, Space drops it).
 * A row keeps its letter wherever it goes, so "C, A, B" said aloud names the sequence.
 */
export function OrderList({
	options,
	order,
	grabbed,
	kbdIdx,
	onMove,
}: {
	options: readonly FormOption[];
	order: readonly number[];
	grabbed: number | null;
	kbdIdx: number | null;
	onMove: (from: number, to: number) => void;
}) {
	const [dragFrom, setDragFrom] = useState<number | null>(null);
	const [over, setOver] = useState<number | null>(null);
	return (
		<ol data-testid="order-list" className="flex flex-col gap-1.5" aria-label="Put in order, first to last">
			{order.map((item, pos) => {
				const o = options[item]!;
				const isGrabbed = grabbed === item;
				return (
					<li
						key={o.value}
						data-kbdrow={pos}
						data-item={item}
						tabIndex={0}
						draggable
						aria-grabbed={isGrabbed}
						aria-label={`${pos + 1}. ${letterOf(item)}: ${o.label}`}
						onDragStart={(e) => {
							setDragFrom(pos);
							e.dataTransfer.effectAllowed = "move";
							e.dataTransfer.setData("text/plain", String(pos));
						}}
						onDragOver={(e) => {
							if (dragFrom === null) return;
							e.preventDefault();
							setOver(pos);
						}}
						onDrop={(e) => {
							e.preventDefault();
							if (dragFrom !== null) onMove(dragFrom, pos);
							setDragFrom(null);
							setOver(null);
						}}
						onDragEnd={() => {
							setDragFrom(null);
							setOver(null);
						}}
						className={cn(
							"flex items-center gap-2 rounded-lg border px-2 py-1.5 text-sm outline-none transition-colors",
							isGrabbed ? "border-primary bg-accent shadow-sm" : "hover:bg-accent/40",
							over === pos && dragFrom !== null && dragFrom !== pos && "border-primary border-dashed",
							pos === kbdIdx && !isGrabbed && "ring-1 ring-border bg-accent/40",
							dragFrom === pos && "opacity-50",
						)}
					>
						<span aria-hidden className="w-4 shrink-0 text-center text-xs tabular-nums text-muted-foreground">
							{pos + 1}
						</span>
						<GripVerticalIcon aria-hidden className="size-4 shrink-0 cursor-grab text-muted-foreground/70" />
						<span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">
							{letterOf(item)}
						</span>
						{o.figure && <OptionFigure src={o.figure} className="w-24 shrink-0" />}
						<span className="min-w-0 flex-1">
							<ToolContentResponse>{o.label}</ToolContentResponse>
						</span>
						<span className="flex shrink-0 flex-col">
							<button
								type="button"
								tabIndex={-1}
								aria-label={`Move ${letterOf(item)} up`}
								disabled={pos === 0}
								onClick={() => onMove(pos, pos - 1)}
								className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
							>
								<ChevronUpIcon className="size-4" />
							</button>
							<button
								type="button"
								tabIndex={-1}
								aria-label={`Move ${letterOf(item)} down`}
								disabled={pos === order.length - 1}
								onClick={() => onMove(pos, pos + 1)}
								className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
							>
								<ChevronDownIcon className="size-4" />
							</button>
						</span>
					</li>
				);
			})}
		</ol>
	);
}

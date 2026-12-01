import type { BotDifficulty } from "@sittuyin/ai";
import { oppositeSide, type Side } from "@sittuyin/engine";
import { type TimeControl, TimeControlSchema } from "@sittuyin/shared";
import { createFileRoute } from "@tanstack/react-router";
import { Bot, RefreshCw } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { SittuyinMatchWorkspace } from "@/components/sittuyin/SittuyinMatchWorkspace";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { type AppLocale, isAppLocale, m } from "@/i18n/locale";
import { useBotMatchAdapter } from "@/lib/adapters/bot-match-adapter";
import {
	type LocalPlayMode,
	useLocalMatchAdapter,
} from "@/lib/adapters/local-match-adapter";

export type BotSideChoice = "red" | "black" | "random";
export type PlayRouteMode = LocalPlayMode | "local_bot";

export interface PlaySearchParams {
	mode?: "pass_and_play" | "sandbox" | "vs_bot";
	difficulty?: BotDifficulty;
	side?: BotSideChoice;
	tc?: TimeControl | "untimed";
}

function isBotDifficulty(value: unknown): value is BotDifficulty {
	return value === "beginner" || value === "intermediate" || value === "master";
}

function isBotSideChoice(value: unknown): value is BotSideChoice {
	return value === "red" || value === "black" || value === "random";
}

export function parsePlaySearch(
	search: Record<string, unknown>,
): PlaySearchParams {
	const result: PlaySearchParams = {};
	if (
		search.mode === "sandbox" ||
		search.mode === "pass_and_play" ||
		search.mode === "vs_bot"
	) {
		result.mode = search.mode;
	}
	if (isBotDifficulty(search.difficulty)) {
		result.difficulty = search.difficulty;
	}
	if (isBotSideChoice(search.side)) {
		result.side = search.side;
	}
	if (search.tc === "untimed") {
		result.tc = "untimed";
	} else {
		const parsedTc = TimeControlSchema.safeParse(search.tc);
		if (parsedTc.success) {
			result.tc = parsedTc.data;
		}
	}
	return result;
}

export function resolveBotHumanSide(
	choice: BotSideChoice,
	rng: () => number = Math.random,
): Side {
	if (choice === "red" || choice === "black") {
		return choice;
	}
	return rng() < 0.5 ? "red" : "black";
}

export const Route = createFileRoute("/$locale/play")({
	validateSearch: parsePlaySearch,
	component: PlayPage,
});

interface LocalPlayWorkspaceProps {
	readonly mode: LocalPlayMode;
	readonly timeControl: TimeControl | null;
	readonly locale: AppLocale;
	readonly toolbar: ReactNode;
	readonly resetRef: React.MutableRefObject<
		((nextTc?: TimeControl | null) => void) | null
	>;
}

function LocalPlayWorkspace({
	mode,
	timeControl,
	locale,
	toolbar,
	resetRef,
}: LocalPlayWorkspaceProps) {
	const { adapter, resetMatch } = useLocalMatchAdapter({
		mode,
		timeControl,
		locale,
	});

	resetRef.current = (nextTc) => {
		if (nextTc !== undefined) {
			resetMatch({ timeControl: nextTc });
		} else {
			resetMatch();
		}
	};

	return (
		<SittuyinMatchWorkspace
			adapter={adapter}
			locale={locale}
			onNewMatch={() => resetMatch()}
			topToolbar={toolbar}
		/>
	);
}

interface BotPlayWorkspaceProps {
	readonly difficulty: BotDifficulty;
	readonly humanSide: Side;
	readonly timeControl: TimeControl | null;
	readonly locale: AppLocale;
	readonly toolbar: ReactNode;
	readonly onNewMatch: () => void;
	readonly onSwapSidesRematch: () => void;
	readonly resetRef: React.MutableRefObject<(() => void) | null>;
}

function BotPlayWorkspace({
	difficulty,
	humanSide,
	timeControl,
	locale,
	toolbar,
	onNewMatch,
	onSwapSidesRematch,
	resetRef,
}: BotPlayWorkspaceProps) {
	const handleDrawDeclined = useCallback(() => {
		toast.info(m.bot_draw_declined({}, { locale }));
	}, [locale]);

	const handleBotError = useCallback((message: string) => {
		toast.error(message);
	}, []);

	const { adapter, resetMatch } = useBotMatchAdapter({
		difficulty,
		humanSide,
		timeControl,
		locale,
		onDrawDeclined: handleDrawDeclined,
		onBotError: handleBotError,
	});

	resetRef.current = resetMatch;

	return (
		<SittuyinMatchWorkspace
			adapter={adapter}
			locale={locale}
			onNewMatch={onNewMatch}
			onSwapSidesRematch={onSwapSidesRematch}
			topToolbar={toolbar}
		/>
	);
}

export function PlayPageView({
	locale,
	search,
}: {
	readonly locale: AppLocale;
	readonly search: PlaySearchParams;
}) {
	const [playMode, setPlayMode] = useState<PlayRouteMode>(() => {
		if (search.mode === "sandbox") return "local_sandbox";
		if (search.mode === "vs_bot") return "local_bot";
		return "local_pass_and_play";
	});
	const [timeControl, setTimeControl] = useState<TimeControl | null>(() =>
		search.tc && search.tc !== "untimed" ? search.tc : null,
	);
	const [botDifficulty, setBotDifficulty] = useState<BotDifficulty>(
		() => search.difficulty ?? "intermediate",
	);
	const [botSideChoice, setBotSideChoice] = useState<BotSideChoice>(
		() => search.side ?? "red",
	);
	// Deterministic SSR-safe initial side; random side is resolved on client mount
	const [resolvedHumanSide, setResolvedHumanSide] = useState<Side>(() =>
		search.side === "black" ? "black" : "red",
	);

	const initialSideParamRef = useRef(search.side);
	useEffect(() => {
		if (initialSideParamRef.current === "random") {
			setResolvedHumanSide(resolveBotHumanSide("random"));
		}
	}, []);

	const localResetRef = useRef<((nextTc?: TimeControl | null) => void) | null>(
		null,
	);
	const botResetRef = useRef<(() => void) | null>(null);

	const handleTimeControlChange = (val: string) => {
		const nextTc: TimeControl | null =
			val === "untimed"
				? null
				: TimeControlSchema.safeParse(val).success
					? (val as TimeControl)
					: null;
		setTimeControl(nextTc);
		if (playMode !== "local_bot") {
			localResetRef.current?.(nextTc);
		}
	};

	const handleDifficultyChange = (val: string) => {
		if (isBotDifficulty(val)) {
			setBotDifficulty(val);
		}
	};

	const handleBotSideChange = (val: string) => {
		if (!isBotSideChoice(val)) return;
		setBotSideChoice(val);
		const nextSide = resolveBotHumanSide(val);
		setResolvedHumanSide(nextSide);
		if (nextSide === resolvedHumanSide) {
			botResetRef.current?.();
		}
	};

	const handleToolbarNewMatch = () => {
		if (playMode === "local_bot") {
			if (botSideChoice === "random") {
				const nextSide = resolveBotHumanSide("random");
				setResolvedHumanSide(nextSide);
				if (nextSide === resolvedHumanSide) {
					botResetRef.current?.();
				}
			} else {
				botResetRef.current?.();
			}
			return;
		}
		localResetRef.current?.();
	};

	const handleBotRematchSameSettings = () => {
		if (botSideChoice === "random") {
			const nextSide = resolveBotHumanSide("random");
			setResolvedHumanSide(nextSide);
			if (nextSide === resolvedHumanSide) {
				botResetRef.current?.();
			}
		} else {
			botResetRef.current?.();
		}
	};

	const handleSwapSidesRematch = () => {
		const swapped = oppositeSide(resolvedHumanSide);
		setResolvedHumanSide(swapped);
		if (botSideChoice !== "random") {
			setBotSideChoice(swapped);
		}
	};

	const toolbar = (
		<div className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-card/90 px-3 py-2">
			<div className="flex flex-wrap items-center gap-2">
				<ToggleGroup
					type="single"
					size="sm"
					value={playMode}
					onValueChange={(val) => {
						if (
							val === "local_pass_and_play" ||
							val === "local_sandbox" ||
							val === "local_bot"
						) {
							setPlayMode(val);
						}
					}}
					aria-label="Local play mode"
				>
					<ToggleGroupItem
						value="local_pass_and_play"
						data-testid="mode-pass-and-play"
					>
						{m.mode_pass_and_play({}, { locale })}
					</ToggleGroupItem>
					<ToggleGroupItem value="local_sandbox" data-testid="mode-sandbox">
						{m.mode_sandbox({}, { locale })}
					</ToggleGroupItem>
					<ToggleGroupItem
						value="local_bot"
						data-testid="mode-vs-bot"
						className="gap-1.5"
					>
						<Bot className="size-3.5" aria-hidden="true" />
						{m.mode_vs_bot({}, { locale })}
					</ToggleGroupItem>
				</ToggleGroup>

				{playMode === "local_bot" ? (
					<div
						data-testid="bot-setup-controls"
						className="flex flex-wrap items-center gap-2"
					>
						<Select
							value={botDifficulty}
							onValueChange={handleDifficultyChange}
						>
							<SelectTrigger
								className="h-8 w-36 text-xs"
								data-testid="bot-difficulty-select"
								aria-label={m.bot_difficulty_label({}, { locale })}
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									<SelectItem value="beginner">
										{m.bot_difficulty_beginner({}, { locale })}
									</SelectItem>
									<SelectItem value="intermediate">
										{m.bot_difficulty_intermediate({}, { locale })}
									</SelectItem>
									<SelectItem value="master">
										{m.bot_difficulty_master({}, { locale })}
									</SelectItem>
								</SelectGroup>
							</SelectContent>
						</Select>

						<Select value={botSideChoice} onValueChange={handleBotSideChange}>
							<SelectTrigger
								className="h-8 w-28 text-xs"
								data-testid="bot-side-select"
								aria-label={m.bot_side_label({}, { locale })}
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									<SelectItem value="red">
										{m.bot_side_red({}, { locale })}
									</SelectItem>
									<SelectItem value="black">
										{m.bot_side_black({}, { locale })}
									</SelectItem>
									<SelectItem value="random">
										{m.bot_side_random({}, { locale })}
									</SelectItem>
								</SelectGroup>
							</SelectContent>
						</Select>
					</div>
				) : null}

				<Select
					value={timeControl ?? "untimed"}
					onValueChange={handleTimeControlChange}
				>
					<SelectTrigger
						className="h-8 w-44 text-xs"
						data-testid="time-control-select"
						aria-label={m.time_control_label({}, { locale })}
					>
						<SelectValue placeholder={m.time_control_untimed({}, { locale })} />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectItem value="untimed">
								{m.time_control_untimed({}, { locale })}
							</SelectItem>
							<SelectItem value="rapid_10_5">
								{m.time_control_rapid_10_5({}, { locale })}
							</SelectItem>
							<SelectItem value="rapid_15_10">
								{m.time_control_rapid_15_10({}, { locale })}
							</SelectItem>
							<SelectItem value="classical_30_0">
								{m.time_control_classical_30_0({}, { locale })}
							</SelectItem>
						</SelectGroup>
					</SelectContent>
				</Select>
			</div>

			<Button
				type="button"
				variant="secondary"
				size="sm"
				data-testid="toolbar-new-match-btn"
				onClick={handleToolbarNewMatch}
			>
				<RefreshCw data-icon="inline-start" />
				{m.new_match({}, { locale })}
			</Button>
		</div>
	);

	if (playMode === "local_bot") {
		return (
			<BotPlayWorkspace
				difficulty={botDifficulty}
				humanSide={resolvedHumanSide}
				timeControl={timeControl}
				locale={locale}
				toolbar={toolbar}
				onNewMatch={handleBotRematchSameSettings}
				onSwapSidesRematch={handleSwapSidesRematch}
				resetRef={botResetRef}
			/>
		);
	}

	return (
		<LocalPlayWorkspace
			mode={playMode}
			timeControl={timeControl}
			locale={locale}
			toolbar={toolbar}
			resetRef={localResetRef}
		/>
	);
}

function PlayPage() {
	const { locale } = Route.useParams();
	const search = Route.useSearch();
	const activeLocale: AppLocale = isAppLocale(locale) ? locale : "my";
	return <PlayPageView locale={activeLocale} search={search} />;
}

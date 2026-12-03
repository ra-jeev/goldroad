import type { Board, HintResult } from '#game/shared/types/game';

export type RoadMode = 'classic' | 'expedition';

/** The public part of a road. Gold routes never leave the server. */
export type PublicRoad = {
  day: string;
  roadNo: number;
  mode: RoadMode;
  board: Board;
  target: number;
};

/**
 * Data stored on the post itself. Reddit sends it to the client with no
 * server call, so the launch screen can paint the board at once. It is
 * shared by all viewers: never put a gold route here. Limit: 2 KB.
 */
export type RoadPostData = {
  day: string;
  roadNo: number;
  target: number;
  rows: number;
  cols: number;
  /** No coin values: the feed must not give a head start before the clock runs. */
  start: number;
  end: number;
  /** The community option this Sunday road was made with. */
  community?: string;
};

export type ErrorResponse = { error: string };

export type Medal = 'gold' | 'silver' | 'bronze';

/** One player's record for one road and mode. The server owns every field. */
export type PlayerRun = {
  /** Tries started. A try starts with the first step off the footprints. */
  attempts: number;
  hintsUsed: number;
  hintsLeft: number;
  /** The hint route revealed so far. Stays across tries, as on the website. */
  guidePath: number[];
  solved: boolean;
  solvedAttempt: number | null;
  medal: Medal | null;
  solveSeconds: number | null;
  /** True once the player has posted their result as a comment. */
  commented: boolean;
  /** True once the solve clock runs: the player pressed Start or took a step. */
  started: boolean;
  /**
   * The walk in progress, kept on the server so it survives a closed app, a
   * new app version (each has its own browser storage) and another device.
   * Empty when no walk is in progress.
   */
  walk: number[];
  /** The device that made the walk change now in force (null: none, or an old app version), and its count. */
  walkBy: string | null;
  walkSeq: number;
  /** The server's number for that change. A device keeps the number its own changes are based on. */
  walkRev: number;
};

/**
 * Marks one walk change: the device (a random id kept in that app version's
 * storage) and its own count of changes, which only goes up.
 */
export type WalkStamp = { by: string; seq: number };

/** The walk change in force after a save: which device made it, and its number. */
export type WalkResponse = Pick<PlayerRun, 'walkBy' | 'walkRev'>;

export type RoadResponse = {
  road: PublicRoad;
  /**
   * True while the clock has not started for a signed-in player: the board
   * then has its shape only, with no coin values and no lanes. /open sends
   * the full board when the player presses Start.
   */
  sealed: boolean;
  username: string | null;
  /** Null when the player is logged out: nothing is saved for them. */
  run: PlayerRun | null;
  /** The player started this mode on some road before: skip the guide. */
  playedBefore: boolean;
  standing: Standing | null;
  /** The week's vote for Sunday's road. Every player can see it. */
  ballot: Ballot;
  /** Set on a Sunday road that the community shaped. */
  community: CommunityPick | null;
  /**
   * The other mode today: its result, so its tab shows a tick before it
   * opens, and whether its clock runs, so an unfinished Expedition reopens.
   */
  other: { solved: boolean; medal: Medal | null; started: boolean } | null;
  /** Streak reminders. Null for a logged-out player. */
  reminder: ReminderState | null;
};

/** Whether the player gets streak reminders, and whether the app asked yet. */
export type ReminderState = {
  on: boolean;
  asked: boolean;
  /** The UTC offset in minutes the reminder time is set for. Null when off. */
  offset: number | null;
};
export type ReminderRequest = { on: boolean; offset?: number } | { asked: true } | { offset: number };
export type ReminderResponse = { reminder: ReminderState };

export type ModeRequest = { mode: RoadMode };
/** `guide` is read only for logged-out players, who have no saved record. */
export type RouteRequest = { mode: RoadMode; path: number[]; guide?: number[] };

export type StartResponse = { run: PlayerRun | null };

/** The clock is running: the full board, and the run with its start time. */
export type OpenResponse = { road: PublicRoad; run: PlayerRun | null };

export type HintResponse = {
  hint: HintResult;
  run: PlayerRun | null;
};

export type FinishResponse = {
  outcome: 'solved' | 'wrong-exit' | 'dead-end';
  score: number;
  run: PlayerRun | null;
  standing: Standing | null;
};

/** One row of the daily leaderboard. */
export type LeaderRow = {
  rank: number;
  name: string;
  attempts: number;
  hints: number;
  seconds: number;
  me: boolean;
};

/** Where a solver stands. Only for logged-in players who solved. */
export type Standing = {
  /** False when the solve came after the post's day: a practice road. */
  counted: boolean;
  rank: number | null;
  players: number;
  /** Days in a row with a counted Classic solve. */
  streak: number;
  bestStreak: number;
  /** The top 10, then the player and the two around them if lower. */
  rows: LeaderRow[];
  /** Shown only to solvers: before a solve it is a spoiler. */
  trap: Trap | null;
};

/** The step where first tries most often left the gold road. */
export type Trap = {
  /** Players whose first try is counted. */
  walkers: number;
  /** Of them, how many found the gold road on that first try. */
  solvedFirst: number;
  /** First tries that took the trap step. */
  trapped: number;
  /** The tile where they went wrong, and the tile they stepped to. */
  from: number | null;
  wrongTo: number | null;
  /** The gold road's step from that same tile. */
  goldTo: number | null;
  /** One gold route, through the trap tile when it can. */
  goldRoute: number[];
};

export type CommentResponse = { commentId: string; run: PlayerRun };

export type CommunityOptionId = 'maze' | 'coins' | 'wide';

/** The vote for the coming Sunday's road. */
export type Ballot = {
  sunday: string;
  options: { id: CommunityOptionId; label: string; blurb: string; votes: number }[];
  total: number;
  myVote: CommunityOptionId | null;
};

/** The option that won a Sunday's vote. */
export type CommunityPick = { id: CommunityOptionId; label: string; votes: number; total: number };

export type VoteRequest = { option: CommunityOptionId };
export type VoteResponse = { ballot: Ballot };

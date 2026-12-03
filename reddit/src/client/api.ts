import type {
  CommentResponse,
  FinishResponse,
  HintResponse,
  OpenResponse,
  RoadMode,
  RoadResponse,
  StartResponse,
  WalkResponse,
  WalkStamp,
  CommunityOptionId,
  ReminderRequest,
  ReminderResponse,
  VoteResponse,
} from '../shared/api';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, body?: unknown, keepalive = false): Promise<T> {
  const response = await fetch(path, {
    keepalive,
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(response.status, detail?.error ?? `Request failed: ${response.status}`);
  }
  return (await response.json()) as T;
}

export const fetchRoad = (mode: RoadMode) => request<RoadResponse>(`/api/road?mode=${mode}`);

export const postOpen = (mode: RoadMode) => request<OpenResponse>('/api/open', { mode });

/** Keep the walk in progress on the server. keepalive lets it finish as the page closes. */
export const postWalk = (mode: RoadMode, path: number[], stamp: WalkStamp, keepalive = false) =>
  request<WalkResponse>('/api/walk', { mode, path, stamp }, keepalive);

export const postStart = (mode: RoadMode) => request<StartResponse>('/api/start', { mode });

export const postHint = (mode: RoadMode, path: number[], guide: number[]) =>
  request<HintResponse>('/api/hint', { mode, path, guide });

export const postFinish = (mode: RoadMode, path: number[], stamp: WalkStamp) =>
  request<FinishResponse>('/api/finish', { mode, path, stamp });

export const postComment = (mode: RoadMode) => request<CommentResponse>('/api/comment', { mode });

export const postSubscribe = () => request<{ subscribed: boolean }>('/api/subscribe', {});

export const postVote = (option: CommunityOptionId) => request<VoteResponse>('/api/vote', { option });

export const postReminder = (body: ReminderRequest) =>
  request<ReminderResponse>('/api/reminder', body);

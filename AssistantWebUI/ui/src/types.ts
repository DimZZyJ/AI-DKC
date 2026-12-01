export type ChatSource = { name: string; location: string; url: string; excerpt: string };

export type ContractBlock = { id: string; text: string; location: string };

export type ContractDocument = { name: string; blocks: ContractBlock[] };

export type ContractIssue = {
  id: string;
  block_id: string;
  quote: string;
  title: string;
  location: string;
  comment: string;
  suggestion: string;
  severity: string;
};

export type ContractResult = {
  issues: ContractIssue[];
  summary: string;
  warnings: string[];
  scope: string;
};

export type AnswerKind = 'answer' | 'error' | 'conflict' | 'missing';

export type Answer = {
  kind: AnswerKind;
  text: string;
  sources: ChatSource[];
  title?: string;
};

export type Turn = { q: string; a?: Answer };

export type Chat = { id: string; sessionId: string; turns: Turn[] };

export type UiMode = 'assistant' | 'contracts';

export type ProjectItem = {
  id: string;
  label: string;
  icon: string;
  mode: UiMode | null;
  enabled: boolean;
};

/** Shape returned by GET /api/config (single source of truth for limits and stubs). */
export type UiConfig = {
  chat: {
    maxInputChars: number;
    maxBodyBytes: number;
    streamTimeoutMs: number;
    slots: number;
  };
  contracts: {
    maxFileMb: number;
    maxChars: number;
    maxPages: number;
    extractTimeoutMs: number;
    ocrPageTimeoutMs: number;
    reviewTimeoutMs: number;
    extractRequestMaxBytes: number;
    reviewRequestMaxBytes: number;
    slots: number;
  };
  samples: string[];
  projects: ProjectItem[];
};

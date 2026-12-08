import type * as SQLite from 'expo-sqlite';
import type { PersonalCardItem, RemoteNode, RemoteSubject, RemoteTextbookSummary, ReviewEventOutcome, ReviewEventPayload, TextbookSnapshotResponse } from '../api/learningApi';
import { advanceSchedule, type CardState, type LearnerSettings, type LocalCard, type ReviewRating } from '../domain/srs';

/**
 * Schema v3 for Phase 1 MVP Learning Engine.
 * IMPORTANT: learning_card_states and learning_review_outbox intentionally do NOT have ON DELETE CASCADE
 * to learning_cards, so updating/replacing a textbook version NEVER wipes learned progress or offline queues.
 */
export const LEARNING_SCHEMA = `
CREATE TABLE IF NOT EXISTS learning_subjects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  color_key TEXT NOT NULL,
  icon_name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS learning_textbooks (
  id TEXT PRIMARY KEY NOT NULL,
  subject_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  grade_label TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  remote_version INTEGER NOT NULL DEFAULT 0,
  local_version INTEGER NOT NULL DEFAULT 0,
  local_sha256 TEXT NOT NULL DEFAULT '',
  card_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_nodes (
  id TEXT PRIMARY KEY NOT NULL,
  textbook_id TEXT NOT NULL REFERENCES learning_textbooks(id) ON DELETE CASCADE,
  parent_id TEXT,
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_local_nodes_book ON learning_nodes(textbook_id, sort_order);

CREATE TABLE IF NOT EXISTS learning_cards (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  textbook_id TEXT NOT NULL REFERENCES learning_textbooks(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  template_type TEXT NOT NULL,
  card_type TEXT NOT NULL DEFAULT 'default',
  prompt_json TEXT NOT NULL,
  answer_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_local_cards_book ON learning_cards(textbook_id, archived, sort_order);

CREATE TABLE IF NOT EXISTS learning_card_states (
  card_id TEXT PRIMARY KEY NOT NULL,
  box INTEGER NOT NULL DEFAULT 0,
  due_on TEXT NOT NULL DEFAULT '',
  last_reviewed_on TEXT NOT NULL DEFAULT '',
  first_learned_on TEXT NOT NULL DEFAULT '',
  last_rating TEXT NOT NULL DEFAULT '',
  state_version INTEGER NOT NULL DEFAULT 0,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_review_outbox (
  event_id TEXT PRIMARY KEY NOT NULL,
  card_id TEXT NOT NULL,
  rating TEXT NOT NULL,
  reviewed_on TEXT NOT NULL,
  base_state_version INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL
);
`;

export const LEARNING_PHASE2_LOCAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS learning_personal_cards_local (
  id TEXT PRIMARY KEY NOT NULL,
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  starred_card_id TEXT NOT NULL DEFAULT '',
  dirty INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_feedback_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  card_id TEXT NOT NULL,
  textbook_id TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
`;

export interface LocalTextbookRow {
  id: string;
  subjectId: string;
  stage: 'primary' | 'junior' | 'senior' | 'extra';
  gradeLabel: string;
  publisher: string;
  title: string;
  description: string;
  remoteVersion: number;
  localVersion: number;
  localSha256: string;
  cardCount: number;
  updatedAt: string;
}

const DEFAULT_SETTINGS: LearnerSettings = {
  stagePreset: 'junior',
  dailyLimit: 25,
  newLimit: 5,
  timezone: 'Asia/Shanghai',
  enabledTextbooks: [],
  disabledNodes: [],
  deferredCards: [],
  wishTitle: '',
  wishCost: 0,
};

function makeEventId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `ev_${Date.now()}_${rand}`;
}

export function createLearningStore(getDb: () => Promise<SQLite.SQLiteDatabase>) {
  return {
    async saveCatalog(subjects: RemoteSubject[], textbooks: RemoteTextbookSummary[]): Promise<void> {
      const db = await getDb();
      await db.withExclusiveTransactionAsync(async (tx) => {
        for (const s of subjects) {
          await tx.runAsync(
            `INSERT INTO learning_subjects (id, name, color_key, icon_name, sort_order) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, color_key=excluded.color_key, icon_name=excluded.icon_name, sort_order=excluded.sort_order`,
            s.id, s.name, s.colorKey, s.iconName, s.sortOrder,
          );
        }
        for (const b of textbooks) {
          await tx.runAsync(
            `INSERT INTO learning_textbooks (id, subject_id, stage, grade_label, publisher, title, description, remote_version, card_count, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               subject_id=excluded.subject_id, stage=excluded.stage, grade_label=excluded.grade_label,
               publisher=excluded.publisher, title=excluded.title, description=excluded.description,
               remote_version=excluded.remote_version, card_count=excluded.card_count, updated_at=excluded.updated_at`,
            b.id, b.subjectId, b.stage, b.gradeLabel, b.publisher, b.title, b.description, b.publishedVersion, b.cardCount, b.updatedAt,
          );
        }
        // Prune local textbooks that have been archived or removed from the server's published catalog.
        // Safe: learning_card_states & learning_review_outbox have NO foreign-key cascade, so history is preserved.
        if (textbooks.length > 0) {
          const placeholders = textbooks.map(() => '?').join(',');
          await tx.runAsync(
            `DELETE FROM learning_textbooks WHERE id NOT IN (${placeholders})`,
            ...textbooks.map((b) => b.id),
          );
        } else {
          await tx.runAsync(`DELETE FROM learning_textbooks`);
        }
      });
    },

    async applyTextbookSnapshot(res: TextbookSnapshotResponse): Promise<void> {
      const db = await getDb();
      const { textbook, nodes, cards } = res.snapshot;
      await db.withExclusiveTransactionAsync(async (tx) => {
        await tx.runAsync(
          `INSERT INTO learning_textbooks (id, subject_id, stage, grade_label, publisher, title, description, remote_version, local_version, local_sha256, card_count, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             subject_id=excluded.subject_id, stage=excluded.stage, grade_label=excluded.grade_label,
             publisher=excluded.publisher, title=excluded.title, description=excluded.description,
             remote_version=excluded.remote_version, local_version=excluded.local_version,
             local_sha256=excluded.local_sha256, card_count=excluded.card_count, updated_at=excluded.updated_at`,
          textbook.id, textbook.subjectId, textbook.stage, textbook.gradeLabel, textbook.publisher, textbook.title,
          textbook.description, res.version, res.version, res.sha256, cards.length, textbook.updatedAt,
        );
        await tx.runAsync(`DELETE FROM learning_nodes WHERE textbook_id = ?`, textbook.id);
        await tx.runAsync(`DELETE FROM learning_cards WHERE textbook_id = ?`, textbook.id);

        for (const n of nodes) {
          await tx.runAsync(
            `INSERT INTO learning_nodes (id, textbook_id, parent_id, title, sort_order) VALUES (?, ?, ?, ?, ?)`,
            n.id, textbook.id, n.parentId ?? null, n.title, n.sortOrder,
          );
        }
        for (const c of cards) {
          await tx.runAsync(
            `INSERT INTO learning_cards (id, item_id, textbook_id, subject_id, node_id, template_type, card_type, prompt_json, answer_json, sort_order, archived)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            c.id, c.itemId, textbook.id, textbook.subjectId, c.nodeId, c.templateType, c.cardType,
            JSON.stringify(c.prompt), JSON.stringify(c.answer), c.sortOrder, c.archived ? 1 : 0,
          );
        }
      });
    },

    async loadAllLocal(): Promise<{
      subjects: RemoteSubject[];
      textbooks: LocalTextbookRow[];
      nodes: RemoteNode[];
      cards: LocalCard[];
      states: Record<string, CardState>;
      settings: LearnerSettings;
      pendingOutboxCount: number;
      syncSeq: number;
    }> {
      const db = await getDb();
      const subRows = await db.getAllAsync<any>(`SELECT id, name, color_key, icon_name, sort_order FROM learning_subjects ORDER BY sort_order ASC`);
      const subjects: RemoteSubject[] = subRows.map((r) => ({
        id: r.id, name: r.name, colorKey: r.color_key, iconName: r.icon_name, sortOrder: r.sort_order,
      }));

      const bookRows = await db.getAllAsync<any>(`SELECT * FROM learning_textbooks ORDER BY stage ASC, subject_id ASC, id ASC`);
      const textbooks: LocalTextbookRow[] = bookRows.map((r) => ({
        id: r.id, subjectId: r.subject_id, stage: r.stage, gradeLabel: r.grade_label, publisher: r.publisher,
        title: r.title, description: r.description, remoteVersion: r.remote_version, localVersion: r.local_version,
        localSha256: r.local_sha256, cardCount: r.card_count, updatedAt: r.updated_at,
      }));

      const nodeRows = await db.getAllAsync<any>(`SELECT id, textbook_id, parent_id, title, sort_order FROM learning_nodes ORDER BY sort_order ASC`);
      const nodes: RemoteNode[] = nodeRows.map((r) => ({
        id: r.id, textbookId: r.textbook_id, parentId: r.parent_id, title: r.title, sortOrder: r.sort_order,
      }));

      const cardRows = await db.getAllAsync<any>(`SELECT * FROM learning_cards WHERE archived = 0 ORDER BY sort_order ASC`);
      const cards: LocalCard[] = cardRows.map((r) => ({
        id: r.id, itemId: r.item_id, textbookId: r.textbook_id, subjectId: r.subject_id, nodeId: r.node_id,
        templateType: r.template_type, cardType: r.card_type,
        prompt: JSON.parse(r.prompt_json), answer: JSON.parse(r.answer_json),
        sortOrder: r.sort_order, archived: r.archived !== 0,
      }));

      const stateRows = await db.getAllAsync<any>(`SELECT * FROM learning_card_states`);
      const states: Record<string, CardState> = {};
      for (const r of stateRows) {
        states[r.card_id] = {
          cardId: r.card_id, box: r.box, dueOn: r.due_on, lastReviewedOn: r.last_reviewed_on,
          firstLearnedOn: r.first_learned_on, lastRating: r.last_rating,
          stateVersion: r.state_version, syncSeq: r.sync_seq, updatedAt: r.updated_at,
        };
      }

      const outboxRow = await db.getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM learning_review_outbox`);
      const metaSettings = await db.getFirstAsync<{ value_json: string }>(`SELECT value_json FROM learning_meta WHERE key = 'settings'`);
      const metaSeq = await db.getFirstAsync<{ value_json: string }>(`SELECT value_json FROM learning_meta WHERE key = 'sync_seq'`);

      return {
        subjects,
        textbooks,
        nodes,
        cards,
        states,
        settings: metaSettings ? { ...DEFAULT_SETTINGS, ...JSON.parse(metaSettings.value_json) } : DEFAULT_SETTINGS,
        pendingOutboxCount: outboxRow?.cnt ?? 0,
        syncSeq: metaSeq ? Number(JSON.parse(metaSeq.value_json)) : 0,
      };
    },

    async saveLocalSettings(settings: LearnerSettings): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        `INSERT INTO learning_meta (key, value_json) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json`,
        JSON.stringify(settings),
      );
    },

    /**
     * Atomic offline review commit:
     * Saves outbox event + optimistically updates learning_card_states in ONE exclusive SQLite transaction.
     */
    async recordOfflineReview(cardId: string, rating: ReviewRating, reviewedOn: string, durationMs = 0): Promise<{ event: ReviewEventPayload; updatedState: CardState }> {
      const db = await getDb();
      const now = new Date().toISOString();
      const eventId = makeEventId();
      const safeDurationMs = Math.max(0, Math.round(durationMs));
      let payload!: ReviewEventPayload;
      let updatedState!: CardState;

      await db.withExclusiveTransactionAsync(async (tx) => {
        const cur = await tx.getFirstAsync<any>(`SELECT * FROM learning_card_states WHERE card_id = ?`, cardId);
        const curBox = cur?.box ?? 0;
        const baseVer = cur?.state_version ?? 0;
        const firstLearned = cur?.first_learned_on || reviewedOn;
        const { nextBox, dueOn } = advanceSchedule(curBox, rating, reviewedOn);

        payload = { eventId, cardId, rating, reviewedOn, baseStateVersion: baseVer, durationMs: safeDurationMs };
        updatedState = {
          cardId,
          box: nextBox,
          dueOn,
          lastReviewedOn: reviewedOn,
          firstLearnedOn: firstLearned,
          lastRating: rating,
          stateVersion: baseVer + 1,
          syncSeq: cur?.sync_seq ?? 0,
          updatedAt: now,
        };

        await tx.runAsync(
          `INSERT INTO learning_review_outbox (event_id, card_id, rating, reviewed_on, base_state_version, duration_ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          eventId, cardId, rating, reviewedOn, baseVer, safeDurationMs, now,
        );

        await tx.runAsync(
          `INSERT INTO learning_card_states (card_id, box, due_on, last_reviewed_on, first_learned_on, last_rating, state_version, sync_seq, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(card_id) DO UPDATE SET
             box=excluded.box, due_on=excluded.due_on, last_reviewed_on=excluded.last_reviewed_on,
             first_learned_on=excluded.first_learned_on, last_rating=excluded.last_rating,
             state_version=excluded.state_version, updated_at=excluded.updated_at`,
          cardId, updatedState.box, updatedState.dueOn, updatedState.lastReviewedOn, updatedState.firstLearnedOn,
          updatedState.lastRating, updatedState.stateVersion, updatedState.syncSeq, updatedState.updatedAt,
        );
      });

      return { event: payload, updatedState };
    },

    async readOutbox(): Promise<ReviewEventPayload[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<any>(`SELECT event_id, card_id, rating, reviewed_on, base_state_version, duration_ms FROM learning_review_outbox ORDER BY created_at ASC`);
      return rows.map((r) => ({
        eventId: r.event_id,
        cardId: r.card_id,
        rating: r.rating,
        reviewedOn: r.reviewed_on,
        baseStateVersion: r.base_state_version,
        durationMs: r.duration_ms ?? 0,
      }));
    },

    async applySyncOutcomes(outcomes: ReviewEventOutcome[], serverStates: CardState[], latestSeq: number, settings?: LearnerSettings): Promise<void> {
      const db = await getDb();
      await db.withExclusiveTransactionAsync(async (tx) => {
        for (const o of outcomes) {
          await tx.runAsync(`DELETE FROM learning_review_outbox WHERE event_id = ?`, o.eventId);
          if (o.archived) {
            await tx.runAsync(`UPDATE learning_cards SET archived = 1 WHERE id = ?`, o.cardId);
          }
          if (o.cardState && o.cardState.cardId) {
            const st = o.cardState;
            await tx.runAsync(
              `INSERT INTO learning_card_states (card_id, box, due_on, last_reviewed_on, first_learned_on, last_rating, state_version, sync_seq, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(card_id) DO UPDATE SET
                 box=excluded.box, due_on=excluded.due_on, last_reviewed_on=excluded.last_reviewed_on,
                 first_learned_on=excluded.first_learned_on, last_rating=excluded.last_rating,
                 state_version=excluded.state_version, sync_seq=excluded.sync_seq, updated_at=excluded.updated_at`,
              st.cardId, st.box, st.dueOn, st.lastReviewedOn, st.firstLearnedOn, st.lastRating, st.stateVersion, st.syncSeq, st.updatedAt,
            );
          }
        }
        for (const st of serverStates) {
          await tx.runAsync(
            `INSERT INTO learning_card_states (card_id, box, due_on, last_reviewed_on, first_learned_on, last_rating, state_version, sync_seq, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(card_id) DO UPDATE SET
               box=excluded.box, due_on=excluded.due_on, last_reviewed_on=excluded.last_reviewed_on,
               first_learned_on=excluded.first_learned_on, last_rating=excluded.last_rating,
               state_version=excluded.state_version, sync_seq=excluded.sync_seq, updated_at=excluded.updated_at`,
            st.cardId, st.box, st.dueOn, st.lastReviewedOn, st.firstLearnedOn, st.lastRating, st.stateVersion, st.syncSeq, st.updatedAt,
          );
        }
        if (latestSeq > 0) {
          await tx.runAsync(
            `INSERT INTO learning_meta (key, value_json) VALUES ('sync_seq', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json`,
            JSON.stringify(latestSeq),
          );
        }
        if (settings) {
          await tx.runAsync(
            `INSERT INTO learning_meta (key, value_json) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json`,
            JSON.stringify(settings),
          );
        }
      });
    },

    async loadPersonalCardsLocal(): Promise<PersonalCardItem[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<any>(`SELECT id, front, back, note, starred_card_id, updated_at FROM learning_personal_cards_local ORDER BY updated_at DESC`);
      return rows.map((r) => ({
        id: r.id, front: r.front, back: r.back, note: r.note, starredCardId: r.starred_card_id || undefined, updatedAt: r.updated_at,
      }));
    },

    async savePersonalCardLocal(card: PersonalCardItem, dirty = true): Promise<void> {
      const db = await getDb();
      const now = card.updatedAt || new Date().toISOString();
      await db.runAsync(
        `INSERT INTO learning_personal_cards_local (id, front, back, note, starred_card_id, dirty, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET front=excluded.front, back=excluded.back, note=excluded.note, dirty=excluded.dirty, updated_at=excluded.updated_at`,
        card.id, card.front, card.back, card.note || '', card.starredCardId || '', dirty ? 1 : 0, now,
      );
    },

    async readDirtyPersonalCards(): Promise<PersonalCardItem[]> {
      const db = await getDb();
      const rows = await db.getAllAsync<any>(`SELECT id, front, back, note, starred_card_id, updated_at FROM learning_personal_cards_local WHERE dirty = 1`);
      return rows.map((r) => ({
        id: r.id, front: r.front, back: r.back, note: r.note, starredCardId: r.starred_card_id || undefined, updatedAt: r.updated_at,
      }));
    },

    async markPersonalCardSynced(id: string): Promise<void> {
      const db = await getDb();
      await db.runAsync(`UPDATE learning_personal_cards_local SET dirty = 0 WHERE id = ?`, id);
    },

    async mergeRemotePersonalCards(remote: PersonalCardItem[]): Promise<void> {
      const db = await getDb();
      await db.withExclusiveTransactionAsync(async (tx) => {
        for (const c of remote) {
          await tx.runAsync(
            `INSERT INTO learning_personal_cards_local (id, front, back, note, starred_card_id, dirty, updated_at)
             VALUES (?, ?, ?, ?, ?, 0, ?)
             ON CONFLICT(id) DO UPDATE SET front=excluded.front, back=excluded.back, note=excluded.note, updated_at=excluded.updated_at
             WHERE learning_personal_cards_local.dirty = 0`,
            c.id, c.front, c.back, c.note || '', c.starredCardId || '', c.updatedAt || new Date().toISOString(),
          );
        }
      });
    },

    async queueFeedbackOffline(item: { id: string; cardId: string; textbookId: string; category: string; note: string }): Promise<void> {
      const db = await getDb();
      await db.runAsync(
        `INSERT OR IGNORE INTO learning_feedback_outbox (id, card_id, textbook_id, category, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        item.id, item.cardId, item.textbookId, item.category, item.note, new Date().toISOString(),
      );
    },

    async readFeedbackOutbox(): Promise<Array<{ id: string; cardId: string; textbookId: string; category: string; note: string }>> {
      const db = await getDb();
      const rows = await db.getAllAsync<any>(`SELECT id, card_id, textbook_id, category, note FROM learning_feedback_outbox ORDER BY created_at ASC`);
      return rows.map((r) => ({ id: r.id, cardId: r.card_id, textbookId: r.textbook_id, category: r.category, note: r.note }));
    },

    async deleteFeedbackOutbox(id: string): Promise<void> {
      const db = await getDb();
      await db.runAsync(`DELETE FROM learning_feedback_outbox WHERE id = ?`, id);
    },

    /** Wipe all local learning tables so logout/account-switch cleanly resets to guest mode with zero data leakage. */
    async clearAllUserData(): Promise<void> {
      const db = await getDb();
      await db.withExclusiveTransactionAsync(async (tx) => {
        await tx.runAsync(`DELETE FROM learning_card_states`);
        await tx.runAsync(`DELETE FROM learning_review_outbox`);
        await tx.runAsync(`DELETE FROM learning_meta`);
        await tx.runAsync(`DELETE FROM learning_personal_cards_local`);
        await tx.runAsync(`DELETE FROM learning_feedback_outbox`);
        await tx.runAsync(`DELETE FROM learning_cards`);
        await tx.runAsync(`DELETE FROM learning_nodes`);
        await tx.runAsync(`DELETE FROM learning_textbooks`);
        await tx.runAsync(`DELETE FROM learning_subjects`);
      });
    },
  };
}

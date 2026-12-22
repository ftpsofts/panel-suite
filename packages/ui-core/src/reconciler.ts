import { applyRfc6902Patch } from './patch.js';
import type { IntentResponse, PanelSnapshot, ServerMutation } from './types.js';

export interface FieldDraft {
  value: unknown;
  localSeq: number;
  submittedSeq: number;
  focused: boolean;
  composing: boolean;
}

export interface DraftConflict {
  path: string;
  serverValue: unknown;
  draftValue: unknown;
  cause: ServerMutation['cause'];
  deferredUntilCompositionEnd: boolean;
}

const SERVER_WINS_CAUSES = new Set([
  'permission_revoked',
  'structural_removal',
  'security_reset',
]);

/**
 * Separates acknowledged server projection from local draft overlay (PRD §4.2, ADR-0001).
 */
export class DraftReconciler {
  public acknowledged: PanelSnapshot | null = null;
  public revision = 0;
  public drafts: Record<string, FieldDraft> = {};
  public conflicts: Record<string, DraftConflict> = {};

  public setFocus(nodeId: string, focused: boolean): void {
    const existing = this.drafts[nodeId];
    if (existing) {
      existing.focused = focused;
    } else if (focused) {
      this.drafts[nodeId] = {
        value: this.acknowledged?.fields[nodeId],
        localSeq: 0,
        submittedSeq: 0,
        focused: true,
        composing: false,
      };
    }
  }

  public setComposing(nodeId: string, composing: boolean): void {
    const existing = this.drafts[nodeId];
    if (existing) {
      existing.composing = composing;
    } else if (composing) {
      this.drafts[nodeId] = {
        value: this.acknowledged?.fields[nodeId],
        localSeq: 0,
        submittedSeq: 0,
        focused: true,
        composing: true,
      };
    }
  }

  public recordLocalEdit(nodeId: string, value: unknown): number {
    const prev = this.drafts[nodeId];
    const nextSeq = (prev?.localSeq ?? 0) + 1;
    this.drafts[nodeId] = {
      value,
      localSeq: nextSeq,
      submittedSeq: prev?.submittedSeq ?? 0,
      focused: prev?.focused ?? true,
      composing: prev?.composing ?? false,
    };
    delete this.conflicts[nodeId];
    return nextSeq;
  }

  public markSubmitted(nodeId: string, seq: number): void {
    const d = this.drafts[nodeId];
    if (d && seq > d.submittedSeq) {
      d.submittedSeq = seq;
    }
  }

  public getLiveValue(nodeId: string): unknown {
    if (nodeId in this.drafts) {
      return this.drafts[nodeId]!.value;
    }
    return this.acknowledged?.fields[nodeId];
  }

  public acceptServerConflict(nodeId: string): void {
    delete this.drafts[nodeId];
    delete this.conflicts[nodeId];
  }

  public reapplyDraftConflict(nodeId: string): void {
    delete this.conflicts[nodeId];
  }

  /**
   * Applies server response strictly to acknowledged projection first, preserving newer local drafts & IME.
   * Returns 'resync_needed' if a patch failed or revision gap occurred.
   */
  public applyResponse(res: IntentResponse): 'applied' | 'ignored_stale' | 'resync_needed' {
    if (res.revision < this.revision) {
      return 'ignored_stale';
    }
    if (res.sync_mode === 'patch' && this.revision > 0 && res.revision > this.revision + 1) {
      return 'resync_needed';
    }

    let nextAck = this.acknowledged;
    if (res.sync_mode === 'snapshot' && res.snapshot) {
      nextAck = structuredClone(res.snapshot);
    } else if (res.sync_mode === 'patch') {
      if (!nextAck) {
        return 'resync_needed';
      }
      try {
        nextAck = applyRfc6902Patch(
          nextAck as unknown as Record<string, unknown>,
          res.patch ?? [],
        ) as unknown as PanelSnapshot;
      } catch {
        return 'resync_needed';
      }
    }

    const prevAckFields = this.acknowledged?.fields ?? {};
    this.acknowledged = nextAck;
    this.revision = res.revision;

    const mutationMap = new Map<string, ServerMutation>();
    for (const mut of res.server_mutations ?? []) {
      mutationMap.set(mut.path, mut);
    }

    // Clear drafts on server-wins effects or deleted paths
    for (const eff of res.effects ?? []) {
      if (eff.type === 'draft.clear' && Array.isArray(eff.payload.paths)) {
        for (const p of eff.payload.paths) {
          if (typeof p === 'string') {
            delete this.drafts[p];
            delete this.conflicts[p];
          }
        }
      }
    }

    const ackSeqs = res.ack_edit_seq ?? {};
    for (const [nodeId, draft] of Object.entries(this.drafts)) {
      const serverVal = nextAck?.fields[nodeId];
      const mut = mutationMap.get(nodeId);

      // Structural removal or permission revocation: server always wins
      if ((nextAck && !(nodeId in nextAck.fields)) || (mut && SERVER_WINS_CAUSES.has(mut.cause))) {
        delete this.drafts[nodeId];
        delete this.conflicts[nodeId];
        continue;
      }

      const ackedSeq = ackSeqs[nodeId] ?? 0;
      const hasNewerLocalEdit = draft.localSeq > ackedSeq;

      if (mut && hasNewerLocalEdit) {
        this.conflicts[nodeId] = {
          path: nodeId,
          serverValue: serverVal,
          draftValue: draft.value,
          cause: mut.cause,
          deferredUntilCompositionEnd: draft.composing,
        };
        continue;
      }

      if (!hasNewerLocalEdit && !draft.composing) {
        if (serverVal !== prevAckFields[nodeId] || ackedSeq >= draft.localSeq) {
          delete this.drafts[nodeId];
          delete this.conflicts[nodeId];
        }
      }
    }

    return 'applied';
  }
}

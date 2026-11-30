import { getGlobalWorkletLogging } from '../../services/interfaces/IWorkletLogging';
import type { RawDaemon_Transaction } from './BlockchainExplorer';

/** Bounds split fan-out; ceil(log2(300)) for config.syncBlockCount. */
export const MAX_FETCH_SPLIT_DEPTH = 9;

export type FetchBlocksRangeFn = (startBlock: number, endBlock: number) => Promise<RawDaemon_Transaction[]>;

function logSkippedHeight(height: number): void {
  try {
    getGlobalWorkletLogging().logging1string1number('fetchBlocksWithSplit: skipping height after persistent fetch failure', height);
  } catch {
    // worklet logging unavailable (unit tests / early boot)
  }
}

/**
 * Inclusive `[startBlock, endBlock]` fetch with binary-split on failure.
 * Skip a failed single height only when its sibling half succeeded; otherwise rethrow
 * so sync idle-retries instead of advancing over unfetched blocks.
 */
export async function fetchTransactionsForBlocksWithSplit(
  fetchRange: FetchBlocksRangeFn,
  startBlock: number,
  endBlock: number,
  depth = 0
): Promise<RawDaemon_Transaction[]> {
  try {
    return await fetchRange(startBlock, endBlock);
  } catch (error) {
    const span = endBlock - startBlock + 1;

    // Lone top-level height: advance past poison rather than idle forever.
    if (span <= 1) {
      if (depth === 0) {
        logSkippedHeight(startBlock);
        return [];
      }
      throw error;
    }

    // Still-wide range at depth cap must not silently skip remaining heights.
    if (depth >= MAX_FETCH_SPLIT_DEPTH) {
      throw error;
    }

    const mid = startBlock + Math.floor((endBlock - startBlock) / 2);
    const leftSpan = mid - startBlock + 1;
    const rightSpan = endBlock - (mid + 1) + 1;

    let left: RawDaemon_Transaction[];
    try {
      left = await fetchTransactionsForBlocksWithSplit(fetchRange, startBlock, mid, depth + 1);
    } catch (leftError) {
      if (leftSpan > 1) {
        throw leftError;
      }
      // Single-height left failed — skip only if right sibling succeeds.
      const right = await fetchTransactionsForBlocksWithSplit(fetchRange, mid + 1, endBlock, depth + 1);
      logSkippedHeight(startBlock);
      return right;
    }

    try {
      const right = await fetchTransactionsForBlocksWithSplit(fetchRange, mid + 1, endBlock, depth + 1);
      return left.concat(right);
    } catch (rightError) {
      if (rightSpan > 1) {
        throw rightError;
      }
      // Single-height right failed — left sibling already succeeded.
      logSkippedHeight(mid + 1);
      return left;
    }
  }
}

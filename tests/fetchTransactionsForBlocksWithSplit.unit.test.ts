import { describe, expect, it, vi } from 'vitest';
import type { RawDaemon_Transaction } from '../model/blockchain/BlockchainExplorer';
import { fetchTransactionsForBlocksWithSplit } from '../model/blockchain/fetchTransactionsForBlocksWithSplit';

const POISON = 2_207_851;

function txAt(height: number, hash: string): RawDaemon_Transaction {
  return { height, hash } as RawDaemon_Transaction;
}

/** Mock daemon: 502 any span containing poison with width > 1; single poison → []; neighbors ok. */
function makePoisonDaemon(opts?: { poisonThrows?: boolean }) {
  const poisonThrows = opts?.poisonThrows ?? false;
  const calls: Array<{ start: number; end: number }> = [];
  const fetchRange = async (start: number, end: number): Promise<RawDaemon_Transaction[]> => {
    calls.push({ start, end });
    if (start <= POISON && POISON <= end) {
      if (start === end) {
        if (poisonThrows) {
          throw new Error('HTTP 502');
        }
        return [];
      }
      throw new Error('HTTP 502');
    }
    const out: RawDaemon_Transaction[] = [];
    if (start <= POISON - 1 && POISON - 1 <= end) out.push(txAt(POISON - 1, 'before'));
    if (start <= POISON + 1 && POISON + 1 <= end) out.push(txAt(POISON + 1, 'after'));
    return out;
  };
  return { fetchRange, calls };
}

describe('fetchTransactionsForBlocksWithSplit', () => {
  it('progresses past a poison height and returns neighboring txs', async () => {
    const { fetchRange, calls } = makePoisonDaemon();
    const start = POISON - 2;
    const end = POISON + 2;

    const txs = await fetchTransactionsForBlocksWithSplit(fetchRange, start, end);

    expect(txs.map((t) => t.height)).toEqual([POISON - 1, POISON + 1]);
    expect(calls.some((c) => c.start === POISON && c.end === POISON)).toBe(true);
    expect(calls[0]).toEqual({ start, end });
  });

  it('skips a single poison height that throws when neighbors succeed', async () => {
    const { fetchRange } = makePoisonDaemon({ poisonThrows: true });
    const txs = await fetchTransactionsForBlocksWithSplit(fetchRange, POISON - 2, POISON + 2);
    expect(txs.map((t) => t.height)).toEqual([POISON - 1, POISON + 1]);
  });

  it('uses a single request when the full range succeeds', async () => {
    const fetchRange = vi.fn(async (start: number, end: number) => [txAt(start, 'ok'), txAt(end, 'ok')]);
    const txs = await fetchTransactionsForBlocksWithSplit(fetchRange, 100, 200);
    expect(fetchRange).toHaveBeenCalledTimes(1);
    expect(fetchRange).toHaveBeenCalledWith(100, 200);
    expect(txs).toHaveLength(2);
  });

  it('treats a top-level failing single height as empty success', async () => {
    const fetchRange = vi.fn(async () => {
      throw new Error('HTTP 502');
    });
    const txs = await fetchTransactionsForBlocksWithSplit(fetchRange, POISON, POISON);
    expect(txs).toEqual([]);
    expect(fetchRange).toHaveBeenCalledTimes(1);
  });

  it('rejects when every height in a multi-height range fails', async () => {
    const fetchRange = vi.fn(async () => {
      throw new Error('HTTP 502');
    });
    await expect(fetchTransactionsForBlocksWithSplit(fetchRange, 100, 104)).rejects.toThrow('HTTP 502');
  });

  it('rejects when one multi-height half fails and the other succeeds', async () => {
    const fetchRange = vi.fn(async (start: number, end: number) => {
      // Fail any range that touches the left half [100, 102]; right half ok.
      if (start <= 102) {
        throw new Error('HTTP 502 left');
      }
      return [txAt(start, 'ok')];
    });
    await expect(fetchTransactionsForBlocksWithSplit(fetchRange, 100, 105)).rejects.toThrow('HTTP 502 left');
  });
});

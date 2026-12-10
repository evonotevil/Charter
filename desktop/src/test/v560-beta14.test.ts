import { describe, expect, it, vi } from "vitest";
import { DueCompletionQueue } from "../screens/dueUndo";

describe("beta.14 申报完成", () => {
  it("离开页面时，动画中的完成立即写入而不是丢掉", () => {
    vi.useFakeTimers();
    const q = new DueCompletionQueue();
    const done: string[] = [];
    q.schedule("a", () => done.push("a"));
    q.schedule("b", () => done.push("b"));
    q.dispose();
    expect(done).toEqual(["a", "b"]);
    vi.runAllTimers();
    expect(done).toEqual(["a", "b"]);
    vi.useRealTimers();
  });
  it("撤销的那一件不会在离开时被写入", () => {
    vi.useFakeTimers();
    const q = new DueCompletionQueue();
    const done: string[] = [];
    q.schedule("a", () => done.push("a"));
    q.cancel("a");
    q.dispose();
    expect(done).toEqual([]);
    vi.useRealTimers();
  });
});

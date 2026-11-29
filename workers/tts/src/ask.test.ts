import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { handleAsk, resetAskForTests } from "./ask";
import type { ExpressBucket, ExpressEnv } from "./express";

function bucket(): ExpressBucket & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key) {
      const value = store.get(key);
      if (value === undefined) return null;
      return { async json() { return JSON.parse(value) as unknown; } };
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

function env(extra: Partial<ExpressEnv> = {}): ExpressEnv & { BUCKET: ReturnType<typeof bucket> } {
  return { BUCKET: bucket(), XAI_API_KEY: "super-secret-key", ...extra };
}

function post(body: unknown) {
  return new Request("https://worker.test/ask", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const answer = {
  lead: "stumbled on 在这里是偶然发现，不是绊倒。",
  points: [
    { head: "偶然发现", body: "接想法或机会，不是路上的障碍。" },
    { head: "对比", body: "come across 更常接人或具体的东西。" },
  ],
  example: { en: "I stumbled on the idea.", zh: "我偶然发现了这个想法。" },
  secret: "super-secret-key",
};

describe("POST /ask", { concurrency: 1 }, () => {
  beforeEach(() => resetAskForTests());

  test("returns a pyramid, strips extras, and caches the same question", async () => {
    const e = env();
    let calls = 0;
    const fetchImpl: typeof fetch = async (_url, init) => {
      calls += 1;
      const payload = JSON.parse(String(init?.body));
      assert.equal(String(payload.messages[1].content).includes("stumbled on"), true);
      assert.equal(String(payload.messages[1].content).includes("come across"), true);
      assert.equal(String(init?.headers && (init.headers as Record<string, string>).Authorization).includes("super-secret-key"), true);
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 });
    };
    const first = await handleAsk(post({ term: "stumbled on", q: "和 come across 区别是什么", sentence: "I stumbled on that." }), e, {}, { fetchImpl });
    const body = await first.json();
    assert.equal(first.status, 200);
    assert.equal(body.lead, answer.lead);
    assert.equal(body.points.length, 2);
    assert.equal(body.secret, undefined);
    assert.equal(JSON.stringify(body).includes("super-secret-key"), false);
    const again = await handleAsk(post({ term: "stumbled on", q: "和 come across 区别是什么", sentence: "I stumbled on that." }), e, {}, { fetchImpl });
    assert.equal((await again.json()).cached, true);
    assert.equal(calls, 1);
  });

  test("does not call the model for an empty question or a missing key", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error("should not call the model");
    };
    const empty = await handleAsk(post({ term: "stumbled on", q: "" }), env(), {}, { fetchImpl });
    assert.equal(empty.status, 400);
    const missing = await handleAsk(post({ term: "stumbled on", q: "什么意思" }), env({ XAI_API_KEY: "" }), {}, { fetchImpl });
    assert.equal(missing.status, 503);
  });
});

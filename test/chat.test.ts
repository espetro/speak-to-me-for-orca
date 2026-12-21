import assert from "node:assert/strict";
import { test } from "node:test";
import { questionText } from "../src/sources/chat.ts";

test("questionText reads one or several questions", () => {
  assert.equal(questionText({ body: { question: "  Which one?  " } }), "Which one?");
  assert.equal(questionText({ body: { questions: [{ question: "First?" }, { question: "Second?" }] } }), "First?\nSecond?");
  assert.equal(questionText(undefined), "");
});

test("questionText comes back empty on malformed payloads instead of throwing", () => {
  assert.equal(questionText({ body: { questions: "oops" as never } }), "");
  assert.equal(questionText({ body: { question: 42 as never } }), "");
  assert.equal(questionText({ body: { questions: [null] as never } }), "");
  assert.equal(questionText({ body: { questions: [{}] } }), "");
  assert.equal(questionText({}), "");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { serverVoice, speechUrl } from "../src/servervoice.ts";
import { isApiVoice, voiceClass } from "../src/voices.ts";

test("speechUrl appends the endpoint unless it is already there", () => {
  assert.equal(speechUrl("http://localhost:8080"), "http://localhost:8080/v1/audio/speech");
  assert.equal(speechUrl("http://localhost:8080/"), "http://localhost:8080/v1/audio/speech");
  assert.equal(speechUrl("http://localhost:8080/v1"), "http://localhost:8080/v1/audio/speech");
  assert.equal(speechUrl("http://localhost:8080/v1/audio/speech"), "http://localhost:8080/v1/audio/speech");
  assert.equal(speechUrl("https://api.openai.com/v1"), "https://api.openai.com/v1/audio/speech");
});

test("serverVoice appears only when the configuration can speak", () => {
  assert.equal(serverVoice(undefined).length, 0);
  assert.equal(serverVoice({ url: "", voice: "alloy" }).length, 0);
  assert.equal(serverVoice({ url: "http://localhost:8080" }).length, 0);
  assert.equal(serverVoice({ url: "http://localhost:8080", voice: "alloy" })[0]?.ShortName, "api:alloy");
  // Named after the model in the list only; the request then carries no voice (below).
  assert.equal(serverVoice({ url: "http://localhost:8080", model: "tts-1" })[0]?.ShortName, "api:tts-1");
});

test("api voices are their own class, neither edge nor offline", () => {
  assert.equal(isApiVoice("api:alloy"), true);
  assert.equal(isApiVoice("say:Alex"), false);
  assert.equal(voiceClass("api:alloy"), "server");
  assert.equal(voiceClass("say:Alex"), "offline");
  assert.equal(voiceClass("en-US-AvaNeural"), "edge");
});

test("a failed bot voice falls back to the usual one, never onto a more exposed service", async () => {
  const { mayFallBack } = await import("../src/voices.ts");
  // A server voice that fails is not read by Microsoft instead; an offline usual voice may read it.
  assert.equal(mayFallBack("api:alloy", "en-US-AvaNeural"), false);
  assert.equal(mayFallBack("api:alloy", "say:Alex"), true);
  assert.equal(mayFallBack("api:alloy", "api:nova"), true);
  // Offline text stays on this computer.
  assert.equal(mayFallBack("say:Alex", "en-US-AvaNeural"), false);
  assert.equal(mayFallBack("say:Alex", "api:alloy"), false);
  assert.equal(mayFallBack("say:Alex", "win:Microsoft Zira Desktop"), true);
  // An Edge voice already sends the text out; any usual voice may read it.
  assert.equal(mayFallBack("es-ES-ElviraNeural", "en-US-AvaNeural"), true);
  assert.equal(mayFallBack("es-ES-ElviraNeural", "say:Alex"), true);
});

test("serverSynthesize posts OpenAI-shaped JSON and reads the audio bytes", async (t) => {
  const { serverSynthesize } = await import("../src/servervoice.ts");
  const { createServer } = await import("node:http");
  const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
  const requests: { auth: string | undefined; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      requests.push({ auth: req.headers.authorization as string | undefined, body });
      res.writeHead(200, { "content-type": "audio/wav" });
      res.end(wav);
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  t.after(() => server.close());

  const clip = await serverSynthesize("hi", {
    voice: "api:alloy",
    rate: "+10%",
    server: { url: `http://localhost:${port}`, key: "k", model: "tts-1", voice: "alloy" },
  } as never);
  assert.deepEqual(new Uint8Array(clip.audio as unknown as ArrayBuffer), wav);
  assert.equal(clip.format, "wav");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].auth, "Bearer k");
  const sent = JSON.parse(requests[0].body);
  assert.equal(sent.model, "tts-1");
  assert.equal(sent.voice, "alloy");
  assert.equal(sent.input, "hi");
  assert.equal(sent.speed, 1.1);
  assert.equal(sent.response_format, "wav");
});

test("serverSynthesize fails plainly on errors and bad configuration", async () => {
  const { serverSynthesize } = await import("../src/servervoice.ts");
  await assert.rejects(() => serverSynthesize("hi", { voice: "api:alloy", server: { url: "", voice: "alloy" } } as never), /set its address/);
  await assert.rejects(() => serverSynthesize("hi", { voice: "api:alloy" } as never), /set its address/);
  await assert.rejects(() => serverSynthesize("hi", { voice: "say:Alex", server: { url: "http://x", voice: "alloy" } } as never), /Not a server voice/);
  await assert.rejects(() => serverSynthesize("hi", { voice: "api:alloy", server: { url: "http://localhost:1", voice: "alloy" } } as never));
});

test("serverSynthesize sends nothing for a request already cancelled", async (t) => {
  const { serverSynthesize } = await import("../src/servervoice.ts");
  const { createServer } = await import("node:http");
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    req.resume();
    res.writeHead(200, { "content-type": "audio/wav" });
    res.end(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]));
  });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  t.after(() => server.close());
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => serverSynthesize("hi", { voice: "api:alloy", rate: "+0%", server: { url: `http://localhost:${port}`, voice: "alloy" } } as never, controller.signal), /cancelled/);
  // Give a request that did go out time to arrive.
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(requests, 0);
});

test("serverSynthesize asks for no voice when only a model is set, and for a voice that was set or saved", async (t) => {
  const { serverSynthesize } = await import("../src/servervoice.ts");
  const { createServer } = await import("node:http");
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      bodies.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "audio/wav" });
      res.end(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]));
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  t.after(() => server.close());
  const url = `http://localhost:${port}`;
  const say = (voice: string, server: object) => serverSynthesize("hi", { voice, rate: "+0%", server: { url, ...server } } as never);
  // Only a model: the listed "api:kokoro" is the model's name, not a voice.
  await say("api:kokoro", { model: "kokoro", voice: "" });
  assert.equal(bodies[0].model, "kokoro");
  assert.equal("voice" in bodies[0], false);
  // A voice written in its own box is sent.
  await say("api:af_bella", { model: "kokoro", voice: "af_bella" });
  assert.equal(bodies[1].voice, "af_bella");
  // A bot's saved server voice is sent even with the voice box now empty.
  await say("api:af_sky", { model: "kokoro", voice: "" });
  assert.equal(bodies[2].voice, "af_sky");
});

test("a server voice is no sign that the online voices came: the saved ones stay, are asked for again, and the online voice's user is told", async () => {
  const { freshVoices } = await import("../src/voices.ts");
  const ava = { ShortName: "en-US-AvaNeural", Locale: "en-US", Gender: "Female" };
  const alex = { ShortName: "say:Alex", Locale: "en-US", Gender: "", Offline: true };
  const server = { ShortName: "api:alloy", Locale: "", Gender: "", FriendlyName: "alloy (server)" };
  // Without the online list, the same with a server voice as without one.
  for (const fetched of [[alex], [alex, server], [server]]) {
    const kept = freshVoices(fetched, [ava, alex], ava.ShortName);
    assert.deepEqual(kept.voices.map((v) => v.ShortName), ["en-US-AvaNeural", ...fetched.map((v) => v.ShortName)]);
    assert.equal(kept.complete, false, "asked for again next time");
    assert.equal(kept.warn, true, "the online voice in use is read from a saved list: the person is told the online voices did not load");
    // Someone reading with this computer's voice or the server's is not told about the online list.
    assert.equal(freshVoices(fetched, [ava, alex], alex.ShortName).warn, !fetched.includes(alex), "an offline voice of the list: no word");
    assert.equal(freshVoices(fetched, [ava, alex], server.ShortName).warn, false, "a server voice: no word, the saved online voices are listed");
    // Nothing saved yet: the person is told the online voices did not load.
    assert.equal(freshVoices(fetched, [], ava.ShortName).warn, true);
  }
  // The online list came: it replaces the saved one.
  const fresh = freshVoices([ava, alex, server], [], ava.ShortName);
  assert.equal(fresh.complete, true);
  assert.equal(fresh.warn, false);
  assert.equal(fresh.voices.length, 3);
});

test("a saved voice that is gone gives way to one of its own class, never across classes or for a language filter", async () => {
  const { replacementVoice } = await import("../src/voices.ts");
  const ava = { ShortName: "en-US-AvaNeural", Locale: "en-US", Gender: "Female" };
  const seoyeon = { ShortName: "ko-KR-SunHiNeural", Locale: "ko-KR", Gender: "Female" };
  const zira = { ShortName: "win:Microsoft Zira Desktop", Locale: "en-US", Gender: "", Offline: true };
  const alex = { ShortName: "say:Alex", Locale: "en-US", Gender: "", Offline: true };
  const piper = { ShortName: "sherpa:piper-en", Locale: "", Gender: "", Offline: true };
  const server = { ShortName: "api:alloy", Locale: "", Gender: "", FriendlyName: "alloy (server)" };
  // The list saved before, where the gone voices' languages are found.
  const saved = [{ ShortName: "win:Microsoft David Desktop", Locale: "en-US", Gender: "", Offline: true }, { ShortName: "say:Daniel", Locale: "en-GB", Gender: "", Offline: true }];
  // Still listed: kept, whatever the language filter says.
  assert.equal(replacementVoice([ava, seoyeon, zira], ava.ShortName, "ko"), undefined);
  // A removed Windows voice: another of this computer's, the same engine first, never an online one.
  assert.equal(replacementVoice([ava, piper, zira], "win:Microsoft David Desktop", "", saved), zira.ShortName);
  // Only an online voice of its language, and one of this computer's of no known language: nothing changes.
  assert.equal(replacementVoice([ava, piper], "win:Microsoft David Desktop", "", saved), undefined);
  assert.equal(replacementVoice([ava, server], "say:Daniel", "", saved), undefined);
  assert.equal(replacementVoice([ava, alex], "say:Daniel", "", saved), alex.ShortName);
  // A dropped Edge voice: another online one, never one of this computer's or the server's.
  assert.equal(replacementVoice([zira, ava], "en-US-JennyNeural"), ava.ShortName);
  assert.equal(replacementVoice([zira, server], "en-US-JennyNeural"), undefined, "no online list: nothing changes");
  // The gone voice's own language comes before the language filter.
  assert.equal(replacementVoice([ava, seoyeon], "en-US-JennyNeural", "ko"), ava.ShortName);
  // A server voice is never swapped.
  assert.equal(replacementVoice([ava, zira], "api:nova"), undefined);
  assert.equal(replacementVoice([], ava.ShortName), undefined);
});

test("a saved voice that is gone gives way to one of its own language, else stays", async () => {
  const { replacementVoice } = await import("../src/voices.ts");
  const v = (ShortName: string, Locale: string, Offline?: boolean) => ({ ShortName, Locale, Gender: "", ...(Offline ? { Offline } : {}) });
  // Edge's list starts with af-ZA; the language comes from the gone voice's own name.
  const edge = [v("af-ZA-AdriNeural", "af-ZA"), v("de-DE-KatjaNeural", "de-DE"), v("en-GB-SoniaNeural", "en-GB"), v("en-US-AvaNeural", "en-US"), v("ko-KR-SunHiNeural", "ko-KR")];
  assert.equal(replacementVoice(edge, "en-US-JennyNeural"), "en-US-AvaNeural", "the same region first");
  assert.equal(replacementVoice(edge, "en-AU-NatashaNeural"), "en-GB-SoniaNeural", "else the same language");
  assert.equal(replacementVoice(edge, "ko-KR-InJoonNeural", "en"), "ko-KR-SunHiNeural", "its own language before the filter");
  assert.equal(replacementVoice(edge, "ja-JP-NanamiNeural"), undefined, "no voice of its language: nothing changes");
  assert.equal(replacementVoice(edge, "ja-JP-NanamiNeural", "en"), undefined, "nor with a filter of another language");
  // Windows voices come in the order they were installed; the gone voice's language is in the list saved before.
  const win = [v("win:Microsoft Hedda Desktop", "de-DE", true), v("win:Microsoft Hazel Desktop", "en-GB", true), v("win:Microsoft Zira Desktop", "en-US", true), v("win:Microsoft Heami Desktop", "ko-KR", true)];
  const saved = [...win, v("win:Microsoft David Desktop", "en-US", true), v("win:Microsoft Haruka Desktop", "ja-JP", true), v("win:Microsoft George Desktop", "en-GB", true)];
  assert.equal(replacementVoice(win, "win:Microsoft David Desktop", "", saved), "win:Microsoft Zira Desktop");
  assert.equal(replacementVoice(win, "win:Microsoft George Desktop", "", saved), "win:Microsoft Hazel Desktop");
  assert.equal(replacementVoice(win, "win:Microsoft Haruka Desktop", "", saved), undefined);
  // Not in the saved list either: the language filter decides, and without one nothing changes.
  assert.equal(replacementVoice(win, "win:Microsoft Mark Desktop", "ko", saved), "win:Microsoft Heami Desktop");
  assert.equal(replacementVoice(win, "win:Microsoft Mark Desktop", "", saved), undefined);
  assert.equal(replacementVoice(win, "win:Microsoft Mark Desktop", "ja", saved), undefined);
  // say voices the same way.
  const say = [v("say:Anna", "de-DE", true), v("say:Daniel", "en-GB", true), v("say:Samantha", "en-US", true), v("say:Yuna", "ko-KR", true)];
  const sayed = [...say, v("say:Alex", "en-US", true), v("say:Karen", "en-AU", true)];
  assert.equal(replacementVoice(say, "say:Alex", "", sayed), "say:Samantha");
  assert.equal(replacementVoice(say, "say:Karen", "", sayed), "say:Daniel");
  assert.equal(replacementVoice(say, "say:Kyoko", "", sayed), undefined);
  assert.equal(replacementVoice(say, "say:Kyoko", "ko", sayed), "say:Yuna");
  // The class rule still holds: a gone online voice never becomes one of this computer's, whatever its language.
  assert.equal(replacementVoice([...win, ...say], "en-US-JennyNeural"), undefined);
  assert.equal(replacementVoice([...edge, ...say], "win:Microsoft David Desktop", "", saved), "say:Samantha");
});

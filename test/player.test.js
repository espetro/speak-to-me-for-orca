import assert from "node:assert/strict";
import { test } from "node:test";
import { filePlayer, fixturePlayer } from "../src/player.ts";
const never = new AbortController().signal;
test("WAV pieces play one at a time, never concatenated", async () => {
    const played = [];
    const play = async (audio) => {
        played.push(Buffer.from(audio));
    };
    const player = filePlayer("wav", never, play);
    const a = Buffer.from("RIFF....WAVEa");
    const b = Buffer.from("RIFF....WAVEb");
    const c = Buffer.from("RIFF....WAVEc");
    player.write(a);
    player.write(b);
    await new Promise((resolve) => setImmediate(resolve));
    player.write(c);
    await player.end();
    assert.deepEqual(played, [a, b, c]);
});
test("a piece written while another plays is not joined to it", async () => {
    const played = [];
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const play = async (audio) => {
        played.push(Buffer.from(audio));
        if (played.length === 1)
            await gate;
    };
    const player = filePlayer("wav", never, play);
    const a = Buffer.from("first");
    const b = Buffer.from("second");
    player.write(a);
    player.write(b);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await player.end();
    assert.equal(played.length, 2);
    assert.deepEqual(played[0], a);
    assert.deepEqual(played[1], b);
});
test("stop drops the pieces still waiting", async () => {
    const played = [];
    const play = async (audio) => {
        played.push(Buffer.from(audio));
        await new Promise(() => { });
    };
    const player = filePlayer("wav", never, play);
    player.write(Buffer.from("first"));
    player.write(Buffer.from("second"));
    await new Promise((resolve) => setImmediate(resolve));
    player.stop();
    player.end().catch(() => { });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(played.length, 1);
});
test("fixturePlayer records what it is given", () => {
    const player = fixturePlayer();
    player.write(Buffer.from("x"));
    assert.equal(player.chunks.length, 1);
});

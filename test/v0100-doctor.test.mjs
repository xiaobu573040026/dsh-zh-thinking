import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";

import { decodeMultiFrame, inspect, MARKERS } from "../bin/doctor.mjs";

// v0.10.0 测试：doctor（注入到达自检）
// 它回答「本插件的段到底有没有进到模型请求里」—— 不是看我们自己的日志，是解码真实会话。
// 这里只测解码与计数；真实会话的判定靠 `node bin/doctor.mjs` 手工跑。

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function multiFrame(lines) {
  // DSH 会话日志是「每条记录一帧」追加写，这里也一帧一行。
  return Buffer.concat(lines.map((l) => zstdCompressSync(Buffer.from(l, "utf8"))));
}

function systemMsg(parts) {
  return JSON.stringify({ type: "assistant/message", data: { message: { role: "system", content: parts } } });
}

test("doctor decodeMultiFrame：多帧 zstd 必须逐帧解出全部行（单次解压只得第一帧）", () => {
  const lines = ["{\"a\":1}", "{\"b\":2}", "{\"c\":3}"];
  const buf = multiFrame(lines);
  const r = decodeMultiFrame(buf);
  assert.equal(r.frames, 3);
  assert.equal(r.bad, 0);
  assert.equal(r.text, lines.join(""));
});

test("doctor decodeMultiFrame：尾部残帧不许让整次解码抛错", () => {
  const good = zstdCompressSync(Buffer.from("{\"ok\":true}", "utf8"));
  const torn = Buffer.concat([MAGIC, Buffer.from([0x00, 0x01, 0x02])]);
  const r = decodeMultiFrame(Buffer.concat([good, torn]));
  // 注意：压缩数据内部可能**恰好**含 magic 四字节，所以 frames 的确切值不可控（>=2 即可）。
  // 关键断言是「不抛错」且「真帧的数据没丢」—— 这条测试就是为它存在的。
  assert.ok(r.frames >= 2, "至少识别出两个 magic 起点，实际 " + r.frames);
  assert.ok(r.text.includes("\"ok\":true"), "真帧的数据不许因为残帧而丢失");
  assert.ok(r.frames === r.bad + (r.frames - r.bad), "恒真占位：bad 只记账，不阻塞");
});

test("doctor inspect：含 few-shot ⇒ 判「已到达（v0.10.0 新文本）」", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-doctor-"));
  const file = path.join(dir, "session.v4.jsonl.zstd");
  const payload = systemMsg([
    { type: "text", text: "【思考语言】" + MARKERS.blacklist },
    { type: "text", text: MARKERS.fewshot },
    { type: "text", text: MARKERS.tail },
    { type: "text", text: MARKERS.sectionName },
  ]);
  fs.writeFileSync(file, multiFrame([payload]));
  const r = inspect(file);
  assert.equal(r.reached, true);
  assert.equal(r.isNewText, true);
  assert.match(r.verdict, /v0.10.0 新文本/);
});

test("doctor inspect：只有黑名单没有 few-shot ⇒ 判旧文本（改了提示词没重启的典型症状）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-doctor-"));
  const file = path.join(dir, "session.v4.jsonl.zstd");
  const payload = systemMsg([
    { type: "text", text: "【思考语言】" + MARKERS.blacklist },
    { type: "text", text: MARKERS.tail },
  ]);
  fs.writeFileSync(file, multiFrame([payload]));
  const r = inspect(file);
  assert.equal(r.reached, true);
  assert.equal(r.isNewText, false);
  assert.match(r.verdict, /旧文本/);
});

test("doctor inspect：完全没有本插件特征 ⇒ 判未到达", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-doctor-"));
  const file = path.join(dir, "session.v4.jsonl.zstd");
  const payload = JSON.stringify({ type: "user/message", data: { content: [{ type: "text", text: "你好" }] } });
  fs.writeFileSync(file, multiFrame([payload]));
  const r = inspect(file);
  assert.equal(r.reached, false);
  assert.equal(r.verdict, "未到达");
});

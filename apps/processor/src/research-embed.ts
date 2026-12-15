// Offline, single-request worker. The server verifies and pins all model files.
import { Tokenizer } from "@huggingface/tokenizers";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

const dir = process.argv[2]!;
const load = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
const tokenizer = new Tokenizer(load("tokenizer.json"), load("tokenizer_config.json"));
const model = await ort.InferenceSession.create(join(dir, "model_quantized.onnx"), {
  intraOpNumThreads: 2,
  interOpNumThreads: 1,
});
const texts: string[] = JSON.parse(readFileSync(0, "utf8"));
const vectors = new Float32Array(texts.length * 384);
for (let i = 0; i < texts.length; i++) {
  const encoded = tokenizer.encode(texts[i]!).ids;
  // Keep both special tokens after truncation.
  const ids = encoded.length > 512 ? [...encoded.slice(0, 511), encoded.at(-1)!] : encoded;
  const tensor = (values: number[]) =>
    new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length]);
  const outputs = await model.run({
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1)),
    token_type_ids: tensor(ids.map(() => 0)),
  });
  const hidden = outputs.last_hidden_state!.data as Float32Array;
  if (hidden.length !== ids.length * 384) throw new Error("Invalid E5 output");
  // No padding. L2 normalization cancels the mean-pooling divisor.
  const row = vectors.subarray(384 * i, 384 * (i + 1));
  for (let j = 0; j < hidden.length; j++) row[j % 384] = row[j % 384]! + hidden[j]!;
  const norm = Math.hypot(...row);
  if (!Number.isFinite(norm) || !norm) throw new Error("Invalid E5 norm");
  for (let j = 0; j < row.length; j++) row[j] = row[j]! / norm;
}
process.stdout.write(Buffer.from(vectors.buffer));

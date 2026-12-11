import { createHash } from "node:crypto";

const PDF_PADDING = Buffer.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function padPassword(password: string): Buffer {
  const input = Buffer.from(password, "latin1");
  const output = Buffer.alloc(32);
  input.copy(output, 0, 0, Math.min(32, input.length));
  for (let i = input.length; i < 32; i += 1) {
    output[i] = PDF_PADDING[i - input.length]!;
  }
  return output;
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    s[i] = i;
  }
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    const tmp = s[i]!;
    s[i] = s[j]!;
    s[j] = tmp;
  }
  const out = Buffer.alloc(data.length);
  let x = 0;
  j = 0;
  for (let k = 0; k < data.length; k += 1) {
    x = (x + 1) & 255;
    j = (j + s[x]!) & 255;
    const tmp = s[x]!;
    s[x] = s[j]!;
    s[j] = tmp;
    const t = (s[x]! + s[j]!) & 255;
    out[k] = data[k]! ^ s[t]!;
  }
  return out;
}

function md5(data: Buffer): Buffer {
  return createHash("md5").update(data).digest();
}

function computeO(userPassword: string, ownerPassword: string): Buffer {
  const paddedUser = padPassword(userPassword);
  const paddedOwner = padPassword(ownerPassword);
  let digest = md5(paddedOwner);
  digest = md5(Buffer.concat([digest, paddedUser]));
  let o = rc4(digest.subarray(0, 5), paddedUser);
  for (let i = 1; i <= 19; i += 1) {
    const key = md5(Buffer.concat([digest.subarray(0, 5), Buffer.from([i])])).subarray(0, 5);
    const cipher = rc4(key, o);
    o = Buffer.from(o.map((byte, idx) => byte ^ cipher[idx]!));
  }
  return o;
}

function computeU(userPassword: string, oValue: Buffer, pValue: number, fileId: Buffer): Buffer {
  const paddedUser = padPassword(userPassword);
  let digest = md5(Buffer.concat([paddedUser, oValue, Buffer.from([pValue & 0xff, (pValue >> 8) & 0xff, (pValue >> 16) & 0xff, (pValue >> 24) & 0xff]), fileId]));
  let u = rc4(digest.subarray(0, 5), paddedUser);
  for (let i = 1; i <= 19; i += 1) {
    const key = md5(Buffer.concat([digest.subarray(0, 5), Buffer.from([i])])).subarray(0, 5);
    const cipher = rc4(key, u);
    u = Buffer.from(u.map((byte, idx) => byte ^ cipher[idx]!));
  }
  return u;
}

function computeFileKey(
  userPassword: string,
  oValue: Buffer,
  pValue: number,
  fileId: Buffer,
): Buffer {
  const paddedUser = padPassword(userPassword);
  return md5(Buffer.concat([paddedUser, oValue, Buffer.from([pValue & 0xff, (pValue >> 8) & 0xff, (pValue >> 16) & 0xff, (pValue >> 24) & 0xff]), fileId])).subarray(0, 5);
}

export function encryptPdfBuffer(
  plainBody: string,
  options: { userPassword?: string; ownerPassword?: string } = {},
): Buffer {
  const userPassword = options.userPassword ?? "user";
  const ownerPassword = options.ownerPassword ?? "owner";
  const fileId = md5(Buffer.from("rag-why-test-id"));
  const pValue = -3904;
  const oValue = computeO(userPassword, ownerPassword);
  const uValue = computeU(userPassword, oValue, pValue, fileId);
  const baseKey = computeFileKey(userPassword, oValue, pValue, fileId);

  const streamMarker = "stream\n";
  const streamIdx = plainBody.indexOf(streamMarker);
  if (streamIdx < 0) {
    throw new Error("Plain PDF missing stream for encryption");
  }
  const contentStart = streamIdx + streamMarker.length;
  const endStreamIdx = plainBody.indexOf("\nendstream", contentStart);
  const plainStream = Buffer.from(plainBody.slice(contentStart, endStreamIdx), "utf8");
  const encryptedStream = rc4(baseKey, plainStream);
  const encHex = encryptedStream.toString("binary");

  const oLiteral = Buffer.from(oValue).toString("latin1");
  const uLiteral = Buffer.from(uValue).toString("latin1");
  const idHex = fileId.toString("hex");

  const prefix = plainBody.slice(0, contentStart);
  const suffix = plainBody.slice(endStreamIdx);
  const beforeEncrypt = `${prefix}${encHex}${suffix}`;

  const encryptObj = `5 0 obj<< /Filter /Standard /V 1 /R 2 /Length 40 /P ${pValue} /O (${escapePdf(oLiteral)}) /U (${escapePdf(uLiteral)}) >>endobj\n`;
  const withEncryptObject = beforeEncrypt.replace(
    "%PDF-1.4\n",
    `%PDF-1.4\n${encryptObj}`,
  );
  const withEncryptedTrailer = withEncryptObject.replace(
    "trailer<< /Size",
    `trailer<< /Encrypt 5 0 R /ID [<${idHex}> <${idHex}>] /Size`,
  );
  return Buffer.from(withEncryptedTrailer, "binary");
}

function escapePdf(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}
/**
 * A random v4 UUID. `crypto.randomUUID` exists only in secure contexts, so a
 * page served over plain http from a non-loopback host (a LAN or tailnet
 * preview) builds the UUID from `crypto.getRandomValues`, which is always there.
 */
export function randomUUID(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const hex = Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (byte, index) =>
      // Byte 6 carries the version (4), byte 8 the RFC 4122 variant.
      (index === 6
        ? (byte & 0x0f) | 0x40
        : index === 8
          ? (byte & 0x3f) | 0x80
          : byte
      )
        .toString(16)
        .padStart(2, "0"),
  );
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

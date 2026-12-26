import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { crc32 } from "./design-shot.ts";
import { ImageSizeError, readImageSize } from "./image-size.ts";

const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) {
        rmSync(root, { force: true, recursive: true });
    }
});

/** A temp file holding `bytes`; the name carries no extension, so only the bytes can tell the format. */
function fileOf(bytes: Uint8Array): string {
    const root = mkdtempSync(join(tmpdir(), "ac-image-size-"));
    roots.push(root);
    const path = join(root, "picture");
    writeFileSync(path, bytes);
    return path;
}

function sizeOf(bytes: Uint8Array): ReturnType<typeof readImageSize> {
    return readImageSize(fileOf(bytes));
}

function uint(value: number, bytes: number, little = false): Buffer {
    const buffer = Buffer.alloc(bytes);
    if (little) {
        buffer.writeUIntLE(value, 0, bytes);
    } else {
        buffer.writeUIntBE(value, 0, bytes);
    }
    return buffer;
}

/** A TIFF block whose IFD0 holds a Make entry, then Orientation. */
function tiff(orientation: number, little: boolean): Buffer {
    const entry = (tag: number, value: number): Buffer => Buffer.concat([
        uint(tag, 2, little),
        uint(3, 2, little),
        uint(1, 4, little),
        uint(value, 2, little),
        uint(0, 2),
    ]);
    return Buffer.concat([
        Buffer.from(little ? "II" : "MM"),
        uint(42, 2, little),
        uint(8, 4, little),
        uint(2, 2, little),
        entry(0x010f, 0),
        entry(0x0112, orientation),
        uint(0, 4),
    ]);
}

function segment(marker: number, payload: Buffer): Buffer {
    return Buffer.concat([
        Buffer.from([0xff, marker]),
        uint(payload.length + 2, 2),
        payload,
    ]);
}

function exifSegment(orientation: number, little = false, thumbnailBytes = 0): Buffer {
    return segment(0xe1, Buffer.concat([
        Buffer.from("Exif\0\0", "latin1"),
        tiff(orientation, little),
        Buffer.alloc(thumbnailBytes),
    ]));
}

/** SOI, the given segments, then a frame header; no image data follows. */
function jpeg(width: number, height: number, segments: Buffer[] = [], frameMarker = 0xc0): Buffer {
    return Buffer.concat([
        Buffer.from([0xff, 0xd8]),
        ...segments,
        segment(frameMarker, Buffer.concat([
            uint(8, 1),
            uint(height, 2),
            uint(width, 2),
            uint(1, 1),
            Buffer.from([1, 0x11, 0]),
        ])),
    ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
    const body = Buffer.concat([
        Buffer.from(type, "latin1"),
        data,
    ]);
    return Buffer.concat([
        uint(data.length, 4),
        body,
        uint(crc32(body), 4),
    ]);
}

/** A whole grayscale PNG, decodable by a real tool. */
function png(width: number, height: number, extra: Buffer[] = []): Buffer {
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk("IHDR", Buffer.concat([
            uint(width, 4),
            uint(height, 4),
            Buffer.from([8, 0, 0, 0, 0]),
        ])),
        ...extra,
        pngChunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function riffChunk(type: string, data: Buffer): Buffer {
    return Buffer.concat([
        Buffer.from(type, "latin1"),
        uint(data.length, 4, true),
        data,
        Buffer.alloc(data.length % 2),
    ]);
}

function webp(...chunks: Buffer[]): Buffer {
    const body = Buffer.concat([
        Buffer.from("WEBP"),
        ...chunks,
    ]);
    return Buffer.concat([
        Buffer.from("RIFF"),
        uint(body.length, 4, true),
        body,
    ]);
}

function vp8(width: number, height: number): Buffer {
    return riffChunk("VP8 ", Buffer.concat([
        Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a]),
        // The top two bits are a scaling hint, not part of the size.
        uint(width | 0x4000, 2, true),
        uint(height | 0x8000, 2, true),
    ]));
}

function vp8l(width: number, height: number): Buffer {
    return riffChunk("VP8L", Buffer.concat([
        Buffer.from([0x2f]),
        uint((width - 1) + (height - 1) * 2 ** 14, 4, true),
    ]));
}

function vp8x(width: number, height: number, flags = 0): Buffer {
    return riffChunk("VP8X", Buffer.concat([
        uint(flags, 4, true),
        uint(width - 1, 3, true),
        uint(height - 1, 3, true),
    ]));
}

describe("PNG", () => {
    test("reads the IHDR size", () => {
        expect(sizeOf(png(70, 30))).toEqual({ width: 70, height: 30, orientation: 1 });
    });

    test("honours an eXIf chunk before the image data", () => {
        const picture = png(70, 30, [pngChunk("eXIf", tiff(6, false))]);
        expect(sizeOf(picture)).toEqual({ width: 30, height: 70, orientation: 6 });
    });
});

describe("JPEG", () => {
    test.each([1, 2, 3, 4, 5, 6, 7, 8])("orientation %i in either byte order", (orientation) => {
        const upright = orientation >= 5 ? { width: 480, height: 640 } : { width: 640, height: 480 };
        for (const little of [true, false]) {
            expect(sizeOf(jpeg(640, 480, [exifSegment(orientation, little)]))).toEqual({ ...upright, orientation });
        }
    });

    test("is 1 without Exif, for a value outside 1..8, and for an Exif block that cannot be parsed", () => {
        const expected = { width: 640, height: 480, orientation: 1 };
        expect(sizeOf(jpeg(640, 480))).toEqual(expected);
        expect(sizeOf(jpeg(640, 480, [exifSegment(0)]))).toEqual(expected);
        expect(sizeOf(jpeg(640, 480, [exifSegment(9)]))).toEqual(expected);
        expect(sizeOf(jpeg(640, 480, [segment(0xe1, Buffer.from("Exif\0\0MM", "latin1"))]))).toEqual(expected);
    });

    test("reaches the frame header past large segments, other APP1s and fill bytes", () => {
        const picture = jpeg(4000, 3000, [
            segment(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x/>", "latin1")),
            exifSegment(8, true, 60_000),
            segment(0xe2, Buffer.alloc(65_533)),
            segment(0xe2, Buffer.alloc(65_533)),
            segment(0xc4, Buffer.alloc(20)),
            Buffer.from([0xff, 0xff]),
        ], 0xc2);
        expect(sizeOf(picture)).toEqual({ width: 3000, height: 4000, orientation: 8 });
    });

    test.skipIf(Bun.which("sips") === null)("reads a JPEG that sips encoded", () => {
        const source = fileOf(png(123, 45));
        const target = `${source}.jpg`;
        const run = Bun.spawnSync(["sips", "-s", "format", "jpeg", source, "--out", target]);
        expect(run.exitCode).toBe(0);
        expect(readImageSize(target)).toEqual({ width: 123, height: 45, orientation: 1 });
    });
});

describe("WebP", () => {
    test("reads the lossy, lossless and extended headers", () => {
        expect(sizeOf(webp(vp8(800, 600)))).toEqual({ width: 800, height: 600, orientation: 1 });
        expect(sizeOf(webp(vp8l(16_384, 3)))).toEqual({ width: 16_384, height: 3, orientation: 1 });
        expect(sizeOf(webp(vp8x(70_000, 50)))).toEqual({ width: 70_000, height: 50, orientation: 1 });
    });

    test("refuses a rotated one, which a browser and a trainer show differently", () => {
        const image = riffChunk("VP8 ", Buffer.alloc(200_001));
        const withExif = (orientation: number) =>
            webp(vp8x(800, 600, 0x08), image, riffChunk("EXIF", tiff(orientation, true)));
        const prefixed = riffChunk("EXIF", Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff(6, false)]));

        expect(sizeOf(withExif(1))).toEqual({ width: 800, height: 600, orientation: 1 });
        expect(() => sizeOf(withExif(6))).toThrow("EXIF orientation 6");
        expect(() => sizeOf(webp(vp8x(800, 600, 0x08), image, prefixed))).toThrow("EXIF orientation 6");
        expect(sizeOf(webp(vp8x(800, 600, 0x08), image))).toEqual({ width: 800, height: 600, orientation: 1 });
    });
});

describe("a bad file", () => {
    const zeroLength = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00]);
    const scanFirst = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]);

    test.each<[string, Buffer, string]>([
        ["an empty file", Buffer.alloc(0), "not a PNG, JPEG or WebP"],
        ["another format", Buffer.from("GIF89a\x01\0\x01\0\0\0"), "not a PNG, JPEG or WebP"],
        ["a PNG cut inside IHDR", png(7, 3).subarray(0, 20), "truncated"],
        ["a PNG cut before its image data", png(7, 3).subarray(0, 33), "truncated"],
        ["a PNG of width zero", png(0, 3), "zero"],
        ["a JPEG cut inside a segment", jpeg(7, 3, [exifSegment(6)]).subarray(0, 20), "truncated"],
        ["a JPEG cut inside the frame header", jpeg(7, 3).subarray(0, 8), "truncated"],
        ["a zero-length JPEG segment", zeroLength, "shorter than its length field"],
        ["a JPEG with no frame header", scanFirst, "no JPEG frame header"],
        ["a JPEG with junk between segments", Buffer.from([0xff, 0xd8, 0x12, 0x34]), "expected a JPEG marker"],
        ["a WebP cut inside its header", webp(vp8(7, 3)).subarray(0, 24), "truncated"],
        ["a WebP with an unknown first chunk", webp(riffChunk("ABCD", Buffer.alloc(10))), "first WebP chunk"],
    ])("%s throws with the path and the reason", (_name, bytes, reason) => {
        const path = fileOf(bytes);
        expect(() => readImageSize(path)).toThrow(ImageSizeError);
        expect(() => readImageSize(path)).toThrow(path);
        expect(() => readImageSize(path)).toThrow(reason);
    });
});

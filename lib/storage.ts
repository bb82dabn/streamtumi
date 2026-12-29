import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { env } from "@/lib/env";

type ObjectMetadata = Record<string, string>;
type StoredObject = { etag?: string; versionId?: string };
type StoredObjectInfo = { size: number; etag?: string };
type ListedObject = { name: string; size: number; etag?: string };

type ClientOptions = {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
};

function stripQuotes(value?: string): string | undefined {
  return value?.replace(/^"|"$/g, "");
}

function bodyToStream(body: unknown): Readable {
  if (body instanceof Readable) return body;
  if (body && typeof (body as { transformToWebStream?: unknown }).transformToWebStream === "function") {
    return Readable.fromWeb(
      (body as { transformToWebStream: () => NodeReadableStream<Uint8Array> }).transformToWebStream(),
    );
  }
  throw new Error("Object response body is not readable.");
}

export class StorageClient {
  private readonly client: S3Client;

  constructor(options: ClientOptions) {
    this.client = new S3Client({
      endpoint: options.endpoint,
      region: options.region,
      credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }

  async bucketExists(bucket: string): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: bucket }));
      return true;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404 || (error as { name?: string }).name === "NotFound") return false;
      throw error;
    }
  }

  async makeBucket(bucket: string, region: string): Promise<void> {
    await this.client.send(new CreateBucketCommand({
      Bucket: bucket,
      ...(region && region !== "us-east-1"
        ? { CreateBucketConfiguration: { LocationConstraint: region as never } }
        : {}),
    }));
  }

  private metadataHeaders(metadata?: ObjectMetadata): { ContentType?: string; CacheControl?: string } {
    return {
      ...(metadata?.["Content-Type"] ? { ContentType: metadata["Content-Type"] } : {}),
      ...(metadata?.["Cache-Control"] ? { CacheControl: metadata["Cache-Control"] } : {}),
    };
  }

  async putObject(
    bucket: string,
    key: string,
    body: Buffer | Readable,
    size?: number,
    metadata?: ObjectMetadata,
  ): Promise<StoredObject> {
    const response = await this.client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ...(size !== undefined ? { ContentLength: size } : {}),
      ...this.metadataHeaders(metadata),
    }));
    return { etag: stripQuotes(response.ETag), versionId: response.VersionId };
  }

  async fPutObject(
    bucket: string,
    key: string,
    filePath: string,
    metadata?: ObjectMetadata,
  ): Promise<StoredObject> {
    const file = await stat(filePath);
    const response = await this.client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: createReadStream(filePath),
      ContentLength: file.size,
      ...this.metadataHeaders(metadata),
    }));
    return { etag: stripQuotes(response.ETag), versionId: response.VersionId };
  }

  async statObject(bucket: string, key: string): Promise<StoredObjectInfo> {
    const response = await this.client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { size: Number(response.ContentLength ?? 0), etag: stripQuotes(response.ETag) };
  }

  async getObject(bucket: string, key: string): Promise<Readable> {
    const response = await this.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return bodyToStream(response.Body);
  }

  async getPartialObject(bucket: string, key: string, offset: number, length: number): Promise<Readable> {
    const response = await this.client.send(new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      Range: `bytes=${offset}-${offset + length - 1}`,
    }));
    return bodyToStream(response.Body);
  }

  async removeObject(bucket: string, key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }

  async removeObjects(bucket: string, keys: string[]): Promise<void> {
    if (!keys.length) return;
    const response = await this.client.send(new DeleteObjectsCommand({
      Bucket: bucket,
      Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
    }));
    if (response.Errors?.length) {
      const first = response.Errors[0];
      throw new Error(`Failed to remove ${response.Errors.length} object(s): ${first?.Message ?? first?.Code ?? "unknown error"}`);
    }
  }

  listObjectsV2(bucket: string, prefix: string, recursive = false): Readable {
    const client = this.client;
    async function* list(): AsyncGenerator<ListedObject> {
      let continuationToken: string | undefined;
      do {
        const response = await client.send(new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ...(recursive ? {} : { Delimiter: "/" }),
          ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
        }));
        for (const item of response.Contents ?? []) {
          if (item.Key) {
            yield { name: item.Key, size: Number(item.Size ?? 0), etag: stripQuotes(item.ETag) };
          }
        }
        continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
      } while (continuationToken);
    }
    return Readable.from(list(), { objectMode: true });
  }
}

const config = env();
const globalForStorage = globalThis as unknown as { channelLoopStorage?: StorageClient };

export const storage =
  globalForStorage.channelLoopStorage ??
  new StorageClient({
    endpoint: `${config.S3_USE_SSL ? "https" : "http"}://${config.S3_ENDPOINT}:${config.S3_PORT}`,
    region: config.S3_REGION,
    accessKeyId: config.S3_ACCESS_KEY,
    secretAccessKey: config.S3_SECRET_KEY,
  });

if (process.env.NODE_ENV !== "production") globalForStorage.channelLoopStorage = storage;

export const bucket = config.S3_BUCKET;

export async function ensureBucket(): Promise<void> {
  if (!(await storage.bucketExists(bucket))) await storage.makeBucket(bucket, config.S3_REGION);
}

export async function removePrefix(prefix: string): Promise<number> {
  const stream = storage.listObjectsV2(bucket, prefix, true);
  let batch: string[] = [];
  let removed = 0;
  for await (const item of stream) {
    if (!item.name) continue;
    batch.push(item.name);
    if (batch.length >= 1000) {
      await storage.removeObjects(bucket, batch);
      removed += batch.length;
      batch = [];
    }
  }
  if (batch.length) {
    await storage.removeObjects(bucket, batch);
    removed += batch.length;
  }
  return removed;
}

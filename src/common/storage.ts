import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { Controller, Get, Inject, Injectable, Param, Res } from '@nestjs/common'
import type { Response } from 'express'
import { Public } from '../auth/access.js'
import { env } from './env.js'
import { bad, notFound } from './errors.js'
import { Clock } from './time.js'

const BLOCK = 5 * 60_000
const isPhoto = (key: string) => key.startsWith('jobs/')
export const MAX_FILE = 10 * 1024 * 1024
const KINDS = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png' } as const
/** Reads the file's first bytes, because names and browser-sent types can lie. */
export function detectMime(b: Buffer): string | undefined {
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return KINDS.pdf
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return KINDS.jpg
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return KINDS.png
  return undefined
}

@Injectable()
export class Storage {
  private s3 = env().STORAGE === 's3' ? new S3Client({ region: env().S3_REGION, endpoint: env().S3_ENDPOINT || undefined, forcePathStyle: !!env().S3_ENDPOINT, credentials: { accessKeyId: env().S3_ACCESS_KEY_ID, secretAccessKey: env().S3_SECRET_ACCESS_KEY } }) : undefined
  constructor(@Inject(Clock) private clock: Clock) {}

  async save(folder: string, file: Express.Multer.File | undefined, imagesOnly = false) {
    if (!file?.buffer?.length) throw bad('Choose a file to upload.')
    const mime = detectMime(file.buffer)
    if (!mime || (imagesOnly && mime === KINDS.pdf)) throw bad(imagesOnly ? 'Upload a JPG or PNG photo.' : 'Upload a PDF, JPG or PNG file.')
    const key = `${folder}/${randomUUID()}`
    if (this.s3) await this.s3.send(new PutObjectCommand({ Bucket: env().S3_BUCKET, Key: key, Body: file.buffer, ContentType: mime }))
    else {
      const p = path.resolve(env().UPLOAD_DIR, key)
      await mkdir(path.dirname(p), { recursive: true })
      await writeFile(p, file.buffer, { mode: 0o600 })
    }
    return { storageKey: key, mime, size: file.buffer.length }
  }
  async read(key: string): Promise<Buffer> {
    if (this.s3) return Buffer.from(await (await this.s3.send(new GetObjectCommand({ Bucket: env().S3_BUCKET, Key: key }))).Body!.transformToByteArray())
    return readFile(path.resolve(env().UPLOAD_DIR, key))
  }
  private sign(data: string) { return createHmac('sha256', env().APP_SECRET).update(`file:${data}`).digest('base64url') }
  /** A private link that works for 5 minutes. Job photo links last up to 10 and stay the same within each 5-minute block, so screens that refresh do not download them again. */
  link(key: string, mime: string) {
    const now = this.clock.now().getTime()
    const data = Buffer.from(JSON.stringify([key, mime, isPhoto(key) ? (Math.floor(now / BLOCK) + 2) * BLOCK : now + BLOCK])).toString('base64url')
    return `/api/files/${data}.${this.sign(data)}`
  }
  open(token: string) {
    const [data = '', sig = ''] = token.split('.')
    const want = this.sign(data)
    if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) throw notFound('File')
    const [key, mime, exp] = JSON.parse(Buffer.from(data, 'base64url').toString()) as [string, string, number]
    if (this.clock.now().getTime() > exp) throw notFound('File')
    return { key, mime }
  }
}

@Controller('files')
export class FilesController {
  constructor(@Inject(Storage) private storage: Storage) {}
  @Public() @Get(':token') async get(@Param('token') token: string, @Res() res: Response) {
    const f = this.storage.open(token)
    const body = await this.storage.read(f.key)
    // The link itself is the key, and the mobile app loads photos from another address.
    res.set({ 'Cross-Origin-Resource-Policy': 'cross-origin', 'Content-Type': f.mime, 'Cache-Control': isPhoto(f.key) ? 'private, max-age=300' : 'private, no-store', 'Content-Disposition': 'inline', 'Content-Security-Policy': "default-src 'none'; sandbox" }).send(body)
  }
}

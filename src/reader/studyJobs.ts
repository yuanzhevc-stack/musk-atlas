/** An mp4 import keeps running after the sheet closes. The page only has to stay open. */
import { useSyncExternalStore } from "react";
import { toast } from "../ui/Toast";
import { rememberReady } from "./fullCache";
import { faststartMp4 } from "./mp4Fast";
import { reader } from "./model";
import { cutStudy, uploadStudy } from "./studyUpload";

export interface StudyJob {
  id: string;
  title: string;
  note: string;
  phase: "work" | "done" | "error";
  lessonId?: string;
  sentences?: number;
  v?: string;
  bytes?: number;
  duration?: number;
}

interface Input {
  file: Blob;
  token: string;
  meta: { height: number; duration: number };
  title: string;
}

let jobs: StudyJob[] = [];
const listeners = new Set<() => void>();
const pending: { id: string; input: Input }[] = [];
let pumping = false;

function emit() {
  jobs = jobs.slice();
  for (const fn of listeners) fn();
}

function patch(id: string, partial: Partial<StudyJob>) {
  jobs = jobs.map((job) => (job.id === id ? { ...job, ...partial } : job));
  emit();
}

export function getStudyJobs(): StudyJob[] {
  return jobs;
}

export function subscribeStudyJobs(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useStudyJobs(): StudyJob[] {
  return useSyncExternalStore(subscribeStudyJobs, getStudyJobs);
}

export function dismissStudyJob(id: string) {
  jobs = jobs.filter((job) => job.id !== id || job.phase === "work");
  emit();
}

export function enqueueStudy(input: Input): string {
  const id = `up-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  jobs = [{ id, title: input.title, note: "正在上传…", phase: "work", duration: input.meta.duration, bytes: input.file.size }, ...jobs];
  pending.push({ id, input });
  emit();
  void pump();
  return id;
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (pending.length) {
      const next = pending.shift();
      if (!next) break;
      await runJob(next.id, next.input);
    }
  } finally {
    pumping = false;
    if (pending.length) void pump();
  }
}

function saveLesson(input: Input, lesson: { v: string; text: string; times: number[]; ends?: number[] }, bytes: number) {
  const saved = reader.addLesson({
    title: input.title,
    text: lesson.text,
    yt: { v: lesson.v, times: lesson.times, ...(lesson.ends?.length === lesson.times.length ? { ends: lesson.ends } : {}), kind: "asr" },
  });
  if (bytes >= 100_000 && input.meta.duration >= 3) rememberReady(lesson.v, bytes, input.meta.duration, true);
  return saved;
}

async function runJob(id: string, input: Input) {
  try {
    patch(id, { note: "正在整理视频…" });
    const file = await faststartMp4(input.file).catch(() => input.file);
    const lesson = await uploadStudy(file, input.token, input.meta, (note) => patch(id, { note }));
    const saved = saveLesson(input, lesson, input.file.size);
    patch(id, { phase: "done", note: "可以学了", lessonId: saved.id, sentences: lesson.times.length, v: lesson.v });
    toast(`${input.title} 好了`, "ok");
  } catch (err) {
    const error = err as Error & { v?: string };
    patch(id, { phase: "error", note: error.message || "上传没有完成。", v: error.v });
    toast(`${input.title} 没完成`, "warn");
  }
}

export async function retryStudyJob(id: string, token: string) {
  const job = jobs.find((row) => row.id === id);
  if (!job || job.phase === "work") return;
  if (!token) {
    patch(id, { note: "先到「我的」登录，再上传。" });
    return;
  }
  if (!job.v) return;
  patch(id, { phase: "work", note: "正在转写…" });
  try {
    const lesson = await cutStudy(job.v, token, (note) => patch(id, { note }));
    const saved = saveLesson(
      { file: new Blob(), token, meta: { height: 480, duration: job.duration || 0 }, title: job.title },
      lesson,
      job.bytes || 0,
    );
    patch(id, { phase: "done", note: "可以学了", lessonId: saved.id, sentences: lesson.times.length, v: lesson.v });
    toast(`${job.title} 好了`, "ok");
  } catch (err) {
    patch(id, { phase: "error", note: (err as Error).message || "转写失败。", v: job.v });
  }
}

/**
 * PocketBase cloud project storage (Phase 2).
 * Keeps `.inkwell` encoding and document loading unchanged while storing the
 * snapshot, thumbnail, metadata, and sharing state on PocketBase.
 */

import {
  pocketBaseFetch,
  pocketBaseJson,
  PocketBaseError,
} from "$lib/auth/pocketbase";
import type { Document } from "$lib/engine/document";
import { loadFromBytes } from "$lib/engine/project/deserialize";
import { makeThumbnail, saveToBytes } from "$lib/engine/project/serialize";
import type { ProjectMeta } from "$lib/storage/projects";

export type CloudRole = "owner" | "editor" | "viewer";
export type CloudInviteRole = "editor" | "viewer";

export interface CloudPerson {
  id: string;
  name: string;
  username: string;
  avatarURL: string;
}

export interface CloudProjectSummary extends ProjectMeta {
  thumbnail: Uint8Array | null;
  owner: CloudPerson;
  editors: CloudPerson[];
  viewers: CloudPerson[];
  role: CloudRole;
}

export interface CloudLoadedProject {
  doc: Document;
  meta: ProjectMeta;
  role: CloudRole;
}

export interface CloudInvite {
  id: string;
  project: string;
  role: CloudInviteRole;
  code: string;
  created: string;
}

export interface RedeemInviteResult {
  projectId: string;
  name: string;
  role: CloudRole;
}

interface CloudRecord {
  id: string;
  name: string;
  width: number;
  height: number;
  owner: string;
  members: string[];
  viewers: string[];
  snapshot: string;
  thumbnail: string;
  createdAt: string;
  modifiedAt: string;
  expand: Record<string, unknown> | null;
}

export async function listCloudProjects(
  token: string,
  userId: string,
): Promise<CloudProjectSummary[]> {
  requireSession(token, userId);

  try {
    const records: CloudRecord[] = [];
    let page = 1;
    let totalPages = 1;

    while (page <= totalPages) {
      const query = new URLSearchParams({
        page: String(page),
        perPage: "100",
        sort: "-updated",
        expand: "owner,members,viewers",
      });
      const data = await pocketBaseJson(
        `/api/collections/projects/records?${query.toString()}`,
        { headers: authHeaders(token) },
      );
      const pageData = asRecord(data);
      const items = Array.isArray(pageData?.items) ? pageData.items : [];

      for (const item of items) {
        const record = parseCloudRecord(item);
        if (record) records.push(record);
      }

      totalPages =
        typeof pageData?.totalPages === "number" ? pageData.totalPages : 1;
      page++;
    }

    let fileToken: string | null = null;
    if (records.some((record) => record.thumbnail !== "")) {
      try {
        fileToken = await getFileToken(token);
      } catch (error) {
        console.warn("[cloud] Could not get a file token for thumbnails:", error);
      }
    }

    const summaries = await Promise.all(
      records.map(async (record): Promise<CloudProjectSummary | null> => {
        const role = roleFor(record, userId);
        if (!role) return null;

        let thumbnail: Uint8Array | null = null;
        if (fileToken && record.thumbnail) {
          try {
            thumbnail = await downloadProtectedFile(
              fileToken,
              record.id,
              record.thumbnail,
            );
          } catch (error) {
            console.warn(
              `[cloud] Could not load the thumbnail for "${record.name}":`,
              error,
            );
          }
        }

        const owner =
          parsePerson(record.expand?.owner) ?? emptyPerson(record.owner);

        return {
          ...metaOf(record),
          thumbnail,
          owner,
          editors: readPeople(record.members, record.expand?.members),
          viewers: readPeople(record.viewers, record.expand?.viewers),
          role,
        };
      }),
    );

    return summaries.filter(
      (summary): summary is CloudProjectSummary => summary !== null,
    );
  } catch (error) {
    throw new Error(`Could not load cloud projects: ${messageOf(error)}`);
  }
}

export async function loadCloudProject(
  id: string,
  token: string,
  userId: string,
): Promise<CloudLoadedProject> {
  requireSession(token, userId);

  try {
    const data = await pocketBaseJson(
      `/api/collections/projects/records/${encodeURIComponent(id)}`,
      { headers: authHeaders(token) },
    );
    const record = parseCloudRecord(data);
    if (!record) {
      throw new Error("PocketBase returned an invalid project record.");
    }

    const role = roleFor(record, userId);
    if (!role) {
      throw new Error("You do not have access to this cloud project.");
    }
    if (!record.snapshot) {
      throw new Error("This cloud project has no saved snapshot yet.");
    }

    const fileToken = await getFileToken(token);
    const bytes = await downloadProtectedFile(
      fileToken,
      record.id,
      record.snapshot,
    );
    const { doc } = await loadFromBytes(bytes);
    return { doc, meta: metaOf(record), role };
  } catch (error) {
    throw new Error(`Could not open the cloud project: ${messageOf(error)}`);
  }
}

export async function createCloudProject(
  doc: Document,
  input: { name: string; width: number; height: number },
  token: string,
  userId: string,
): Promise<ProjectMeta> {
  requireSession(token, userId);

  try {
    const now = new Date().toISOString();
    const bytes = await saveToBytes(doc, {
      id: crypto.randomUUID(),
      name: input.name,
      createdAt: now,
      modifiedAt: now,
    });
    const thumbnail = await makeThumbnail(doc);

    const form = new FormData();
    form.append("name", input.name);
    form.append("width", String(doc.width));
    form.append("height", String(doc.height));
    form.append("owner", userId);
    form.append(
      "snapshot",
      new Blob([new Uint8Array(bytes)], {
        type: "application/octet-stream",
      }),
      "project.inkwell",
    );
    form.append(
      "thumbnail",
      new Blob([new Uint8Array(thumbnail)], { type: "image/png" }),
      "thumbnail.png",
    );

    const data = await pocketBaseJson("/api/collections/projects/records", {
      method: "POST",
      headers: { Authorization: token, Accept: "application/json" },
      body: form,
    });
    const record = parseCloudRecord(data);
    if (!record) {
      throw new Error("PocketBase returned an invalid project record.");
    }
    return metaOf(record);
  } catch (error) {
    throw new Error(
      `Could not create the cloud project: ${messageOf(error)}`,
    );
  }
}

export async function saveCloudProject(
  doc: Document,
  meta: { id: string; name: string; createdAt: string },
  token: string,
): Promise<ProjectMeta> {
  if (!token) throw new Error("Sign in to save cloud projects.");

  try {
    const modifiedAt = new Date().toISOString();
    const bytes = await saveToBytes(doc, {
      id: meta.id,
      name: meta.name,
      createdAt: meta.createdAt,
      modifiedAt,
    });
    const thumbnail = await makeThumbnail(doc);

    const form = new FormData();
    form.append("name", meta.name);
    form.append(
      "snapshot",
      new Blob([new Uint8Array(bytes)], {
        type: "application/octet-stream",
      }),
      "project.inkwell",
    );
    form.append(
      "thumbnail",
      new Blob([new Uint8Array(thumbnail)], { type: "image/png" }),
      "thumbnail.png",
    );

    const data = await pocketBaseJson(
      `/api/collections/projects/records/${encodeURIComponent(meta.id)}`,
      {
        method: "PATCH",
        headers: { Authorization: token, Accept: "application/json" },
        body: form,
      },
    );
    const record = parseCloudRecord(data);
    if (!record) {
      throw new Error("PocketBase returned an invalid project record.");
    }
    return metaOf(record);
  } catch (error) {
    throw new Error(`Could not save the cloud project: ${messageOf(error)}`);
  }
}

export async function renameCloudProject(
  id: string,
  name: string,
  token: string,
): Promise<ProjectMeta> {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error("Project name cannot be empty.");
  requireToken(token);

  try {
    const data = await pocketBaseJson(
      `/api/collections/projects/records/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: authHeaders(token, { "Content-Type": "application/json" }),
        body: JSON.stringify({ name: trimmed }),
      },
    );
    const record = parseCloudRecord(data);
    if (!record) {
      throw new Error("PocketBase returned an invalid project record.");
    }
    return metaOf(record);
  } catch (error) {
    throw new Error(`Could not rename the cloud project: ${messageOf(error)}`);
  }
}

export async function deleteCloudProject(
  id: string,
  token: string,
): Promise<void> {
  requireToken(token);

  try {
    await pocketBaseJson(
      `/api/collections/projects/records/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { Authorization: token, Accept: "application/json" },
      },
    );
  } catch (error) {
    throw new Error(`Could not delete the cloud project: ${messageOf(error)}`);
  }
}

export async function listProjectInvites(
  projectId: string,
  token: string,
): Promise<CloudInvite[]> {
  requireToken(token);

  try {
    const query = new URLSearchParams({
      filter: `project="${projectId}"`,
      sort: "-created",
      perPage: "100",
    });
    const data = await pocketBaseJson(
      `/api/collections/project_invites/records?${query.toString()}`,
      { headers: authHeaders(token) },
    );
    const pageData = asRecord(data);
    const items = Array.isArray(pageData?.items) ? pageData.items : [];
    const invites: CloudInvite[] = [];

    for (const item of items) {
      const invite = parseInvite(item);
      if (invite) invites.push(invite);
    }
    return invites;
  } catch (error) {
    throw new Error(`Could not load invite codes: ${messageOf(error)}`);
  }
}

export async function createProjectInvite(
  projectId: string,
  role: CloudInviteRole,
  token: string,
): Promise<CloudInvite> {
  requireToken(token);

  try {
    const code = createInviteCode();
    const data = await pocketBaseJson(
      "/api/collections/project_invites/records",
      {
        method: "POST",
        headers: authHeaders(token, { "Content-Type": "application/json" }),
        body: JSON.stringify({ project: projectId, role, code }),
      },
    );
    const invite = parseInvite(data);
    if (!invite) {
      throw new Error("PocketBase returned an invalid invite record.");
    }
    return invite;
  } catch (error) {
    throw new Error(`Could not create an invite code: ${messageOf(error)}`);
  }
}

export async function deleteProjectInvite(
  id: string,
  token: string,
): Promise<void> {
  requireToken(token);

  try {
    await pocketBaseJson(
      `/api/collections/project_invites/records/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { Authorization: token, Accept: "application/json" },
      },
    );
  } catch (error) {
    throw new Error(`Could not revoke the invite code: ${messageOf(error)}`);
  }
}

export async function redeemProjectInvite(
  code: string,
  token: string,
): Promise<RedeemInviteResult> {
  requireToken(token);
  const trimmed = code.trim().toLowerCase();
  if (trimmed.length === 0) throw new Error("Enter an invite code.");

  try {
    const data = await pocketBaseJson("/api/inkwell/redeem-invite", {
      method: "POST",
      headers: authHeaders(token, { "Content-Type": "application/json" }),
      body: JSON.stringify({ code: trimmed }),
    });
    const record = asRecord(data);
    if (!record) {
      throw new Error("PocketBase returned an invalid invite response.");
    }
    const projectId = requireStringValue(record.projectId, "project id");
    const name = readString(record.name) || "Shared project";
    const rawRole = readString(record.role);
    const role: CloudRole =
      rawRole === "owner" || rawRole === "viewer" ? rawRole : "editor";
    return { projectId, name, role };
  } catch (error) {
    throw new Error(`Could not redeem the invite: ${messageOf(error)}`);
  }
}

function requireToken(token: string): void {
  if (!token) throw new Error("Sign in with Discord to use cloud projects.");
}

function requireSession(token: string, userId: string): void {
  requireToken(token);
  if (!userId) throw new Error("Sign in with Discord to use cloud projects.");
}

function authHeaders(
  token: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return { Authorization: token, Accept: "application/json", ...extra };
}

async function getFileToken(token: string): Promise<string> {
  const data = await pocketBaseJson("/api/files/token", {
    method: "POST",
    headers: { Authorization: token, Accept: "application/json" },
  });
  const record = asRecord(data);
  return requireStringValue(record?.token, "file token");
}

async function downloadProtectedFile(
  fileToken: string,
  recordId: string,
  fileName: string,
): Promise<Uint8Array> {
  const path =
    `/api/files/projects/${encodeURIComponent(recordId)}/` +
    `${encodeURIComponent(fileName)}?token=${encodeURIComponent(fileToken)}`;
  const response = await pocketBaseFetch(path);
  if (!response.ok) {
    throw new PocketBaseError(
      `Could not download ${fileName} (${response.status}).`,
      response.status,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

function parseCloudRecord(value: unknown): CloudRecord | null {
  const record = asRecord(value);
  if (!record) return null;

  const id = readString(record.id);
  const name = readString(record.name);
  const width = readNumber(record.width);
  const height = readNumber(record.height);
  const owner = readId(record.owner);
  if (
    !id ||
    !name ||
    !owner ||
    !Number.isInteger(width) ||
    width <= 0 ||
    !Number.isInteger(height) ||
    height <= 0
  ) {
    return null;
  }

  return {
    id,
    name,
    width,
    height,
    owner,
    members: readIds(record.members),
    viewers: readIds(record.viewers),
    snapshot: readString(record.snapshot),
    thumbnail: readString(record.thumbnail),
    createdAt: normalizeDate(readString(record.created)),
    modifiedAt: normalizeDate(readString(record.updated)),
    expand: asRecord(record.expand),
  };
}

function parseInvite(value: unknown): CloudInvite | null {
  const record = asRecord(value);
  if (!record) return null;

  const id = readString(record.id);
  const project = readId(record.project);
  const code = readString(record.code);
  const role = readString(record.role);
  if (!id || !project || !code) return null;

  return {
    id,
    project,
    role: role === "viewer" ? "viewer" : "editor",
    code,
    created: normalizeDate(readString(record.created)),
  };
}

function parsePerson(value: unknown): CloudPerson | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = readString(record.id);
  if (!id) return null;
  return {
    id,
    name: readString(record.name),
    username:
      readString(record.discordUsername) || readString(record.username),
    avatarURL: readString(record.avatarURL),
  };
}

function readPeople(ids: string[], expanded: unknown): CloudPerson[] {
  const raw = Array.isArray(expanded) ? expanded : expanded ? [expanded] : [];
  const people = new Map<string, CloudPerson>();
  for (const entry of raw) {
    const person = parsePerson(entry);
    if (person) people.set(person.id, person);
  }
  return ids.map((id) => people.get(id) ?? emptyPerson(id));
}

function emptyPerson(id: string): CloudPerson {
  return { id, name: "", username: "", avatarURL: "" };
}

function roleFor(record: CloudRecord, userId: string): CloudRole | null {
  if (record.owner === userId) return "owner";
  if (record.members.includes(userId)) return "editor";
  if (record.viewers.includes(userId)) return "viewer";
  return null;
}

function metaOf(record: CloudRecord): ProjectMeta {
  return {
    id: record.id,
    name: record.name,
    createdAt: record.createdAt,
    modifiedAt: record.modifiedAt,
    width: record.width,
    height: record.height,
  };
}

function normalizeDate(value: string): string {
  const candidate = value.includes(" ") ? value.replace(" ", "T") : value;
  const parsed = Date.parse(candidate);
  return Number.isNaN(parsed)
    ? new Date(0).toISOString()
    : new Date(parsed).toISOString();
}

function createInviteCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : NaN;
}

function readId(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return "";
}

function readIds(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  if (typeof value === "string" && value.length > 0) return [value];
  return [];
}

function requireStringValue(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`PocketBase did not return a valid ${label}.`);
  }
  return value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

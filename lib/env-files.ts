/**
 * A website's environment file (0030): the rules the browser applies before an
 * upload, and the names it reads and saves files under. The database repeats
 * the limits; these say why before a round trip.
 */

/** The largest file the database takes. A real one is a few KB. */
export const ENV_FILE_MAX_BYTES = 64 * 1024;

/** Versions a site keeps; a sixth upload drops the oldest. */
export const ENV_FILE_VERSIONS = 5;

/** Lines of NAME=value, `export` allowed. Mirrors env_variable_count() in SQL. */
export const countEnvVariables = (content: string) =>
  content
    .split(/\r?\n/)
    .filter((line) => /^\s*(export\s+)?[A-Za-z_][A-Za-z0-9_.]*\s*=/.test(line)).length;

export const envByteLength = (content: string) => new TextEncoder().encode(content).length;

/** Why this text cannot be kept as an environment file, or null if it can. */
export function envContentProblem(content: string): string | null {
  if (!content.trim()) return "The environment file is empty.";
  // A NUL cannot be stored, and U+FFFD is what decoding leaves of bytes that
  // were never text: either way this is not a .env.
  if (/[\u0000�]/.test(content)) return "That isn't a text file.";
  if (envByteLength(content) > ENV_FILE_MAX_BYTES) {
    return "That's over 64 KB - far bigger than an environment file. Is it the right file?";
  }
  return null;
}

/** Reads a picked file as text, or says why it can't be used. */
export async function readEnvFile(file: File): Promise<{ content: string } | { error: string }> {
  // Checked before reading, so a large file picked by mistake is never loaded.
  if (file.size > ENV_FILE_MAX_BYTES) {
    return { error: "That's over 64 KB - far bigger than an environment file. Is it the right file?" };
  }
  let content: string;
  try {
    content = await file.text();
  } catch {
    return { error: "That file couldn't be read." };
  }
  const problem = envContentProblem(content);
  return problem ? { error: problem } : { content };
}

/**
 * What an uploaded file is called in its project. A copy that went through a
 * browser or a rename loses or gains a prefix ("env.local",
 * "nakshatra.env.local"); both are ".env.local".
 */
export function projectEnvFileName(uploaded: string) {
  const name = uploaded.trim();
  const fromEnv = name.match(/\.env(\.[^.\\/]+)*$/i);
  if (fromEnv) return fromEnv[0];
  if (/^env(\.|$)/i.test(name)) return `.${name}`;
  return name || ".env.local";
}

/**
 * The name a download is saved under: "nakshatra-auris.env.local". Browsers
 * strip a leading dot from downloads, and the site's name tells one client's
 * file from another's in the Downloads folder.
 */
export function envDownloadName(siteName: string, fileName: string) {
  const slug =
    siteName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "website";
  return slug + (fileName.startsWith(".") ? fileName : `.${fileName}`);
}

/** Hands text to the browser as a file download. */
export function saveTextFile(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The download has its own reference by now; this one only holds memory.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

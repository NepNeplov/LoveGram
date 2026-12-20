import fs from "fs";
import path from "path";
import { jsonStore } from "./db.js";
import { uid } from "./util.js";
import { findUserById, publicUser } from "./auth.js";
import {
  canCommentBySettings,
  canViewProfileBySettings,
  canViewStoriesBySettings,
  isFollowing,
  normalizeUserPrivacySettings,
} from "./privacy.js";

const DATA_DIR = path.join(process.cwd(), "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

export const REEL_CATEGORIES = [
  { id: "all", title: "Для тебя", emoji: "✨", description: "умная лента рекомендаций" },
  { id: "following", title: "Подписки", emoji: "👥", description: "авторы, на которых ты подписан" },
  { id: "games", title: "Игры", emoji: "🎮", description: "клипы, мемы, стрим-моменты" },
  { id: "music", title: "Музыка", emoji: "🎵", description: "треки, биты, лайвы" },
  { id: "auto", title: "Авто", emoji: "🚗", description: "машины, тюнинг, дороги" },
  { id: "ai", title: "AI", emoji: "❤️", description: "нейросети, промпты, генерации" },
  { id: "sport", title: "Спорт", emoji: "⚽", description: "спорт и тренировки" },
  { id: "tech", title: "Технологии", emoji: "💻", description: "гаджеты, код, будущее" },
  { id: "memes", title: "Мемы", emoji: "😂", description: "быстрый юмор" }
];

function now() { return Date.now(); }
function normalizeList(v) {
  if (Array.isArray(v)) return v.map(String).map(s => s.trim()).filter(Boolean);
  return String(v || "").split(",").map(s => s.trim()).filter(Boolean);
}
function slugify(text = "channel") {
  const base = String(text).toLowerCase().trim()
    .replace(/[^a-z0-9а-яёіїєґ_\-\s]/gi, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 42) || "channel";
  let slug = base;
  let n = 2;
  while (jsonStore.find("channels", c => c.slug === slug)) slug = `${base}-${n++}`;
  return slug;
}
function roleFor(channelId, userId) {
  const sub = jsonStore.get("channel_subscriptions", `${channelId}_${userId}`);
  return sub?.role || null;
}
function isChannelAllowed(ch, meId) {
  return ch.visibility === "public" || ch.owner_id === meId || !!jsonStore.get("channel_subscriptions", `${ch.id}_${meId}`);
}
function count(collection, predicate) { return jsonStore.filter(collection, predicate).length; }

export function publicChannel(ch, meId = null) {
  const sub = meId ? jsonStore.get("channel_subscriptions", `${ch.id}_${meId}`) : null;
  const myRole = ch.owner_id === meId ? "owner" : (sub?.role || null);
  return {
    id: ch.id,
    title: ch.title,
    slug: ch.slug,
    description: ch.description || "",
    avatarUrl: ch.avatar_url || "",
    ownerId: ch.owner_id,
    visibility: ch.visibility || "public",
    permissions: ch.permissions || { comments: true, reactions: true, forwards: true },
    inviteCode: ch.visibility === "private" && ["owner", "admin"].includes(myRole) ? ch.invite_code : undefined,
    publicLink: ch.visibility === "public" ? `/c/${ch.slug}` : null,
    inviteLink: ch.visibility === "private" && ["owner", "admin"].includes(myRole) ? `/join/${ch.invite_code}` : null,
    subscribersCount: count("channel_subscriptions", s => s.channel_id === ch.id),
    postsCount: count("channel_posts", p => p.channel_id === ch.id),
    isSubscribed: !!sub || ch.owner_id === meId,
    myRole,
    createdAt: ch.created_at,
    updatedAt: ch.updated_at,
  };
}

export function listChannels({ meId, scope = "discover", q = "" } = {}) {
  if (!jsonStore.getAll("channels").length) seedDemoChannels();
  let channels = jsonStore.getAll("channels");
  if (scope === "mine") channels = channels.filter(ch => ch.owner_id === meId || jsonStore.get("channel_subscriptions", `${ch.id}_${meId}`));
  else if (scope === "admin") channels = channels.filter(ch => ["owner", "admin"].includes(ch.owner_id === meId ? "owner" : roleFor(ch.id, meId)));
  else channels = channels.filter(ch => ch.visibility === "public" || ch.owner_id === meId || jsonStore.get("channel_subscriptions", `${ch.id}_${meId}`));
  if (q) {
    const needle = String(q).toLowerCase();
    channels = channels.filter(ch => `${ch.title} ${ch.description} ${ch.slug}`.toLowerCase().includes(needle));
  }
  return channels.sort((a,b)=>(b.updated_at||b.created_at||0)-(a.updated_at||a.created_at||0)).map(ch => publicChannel(ch, meId));
}

export function createChannel({ ownerId, title, description = "", visibility = "public", avatarUrl = "", permissions = {} }) {
  const id = uid();
  const t = now();
  const ch = {
    id,
    owner_id: ownerId,
    title: title?.trim() || "Новый канал",
    slug: slugify(title),
    description: String(description || "").slice(0, 500),
    avatar_url: avatarUrl,
    visibility: visibility === "private" ? "private" : "public",
    invite_code: uid(),
    permissions: { comments: true, reactions: true, forwards: true, ...permissions },
    created_at: t,
    updated_at: t,
  };
  jsonStore.set("channels", id, ch);
  jsonStore.set("channel_subscriptions", `${id}_${ownerId}`, { channel_id: id, user_id: ownerId, role: "owner", joined_at: t });
  return publicChannel(ch, ownerId);
}

export function updateChannel({ channelId, actorId, patch = {} }) {
  const ch = jsonStore.get("channels", channelId) || jsonStore.find("channels", c => c.slug === channelId);
  if (!ch) return null;
  const role = ch.owner_id === actorId ? "owner" : roleFor(ch.id, actorId);
  if (!['owner', 'admin'].includes(role)) return { error: "Редактировать канал могут только владелец или админ." };
  const next = {
    ...ch,
    title: patch.title !== undefined ? String(patch.title).trim().slice(0, 80) || ch.title : ch.title,
    description: patch.description !== undefined ? String(patch.description).slice(0, 500) : ch.description,
    avatar_url: patch.avatarUrl !== undefined ? String(patch.avatarUrl) : ch.avatar_url,
    visibility: patch.visibility === "private" ? "private" : patch.visibility === "public" ? "public" : ch.visibility,
    permissions: patch.permissions ? { ...(ch.permissions || {}), ...patch.permissions } : (ch.permissions || {}),
    updated_at: now(),
  };
  jsonStore.set("channels", ch.id, next);
  return publicChannel(next, actorId);
}

export function getChannel(idOrSlug, meId) {
  const ch = jsonStore.get("channels", idOrSlug) || jsonStore.find("channels", c => c.slug === idOrSlug || c.invite_code === idOrSlug);
  if (!ch) return null;
  if (!isChannelAllowed(ch, meId)) return { locked: true, ...publicChannel(ch, meId) };
  return publicChannel(ch, meId);
}

export function joinChannel(channelId, meId, inviteCode = null) {
  const ch = jsonStore.get("channels", channelId) || jsonStore.find("channels", c => c.invite_code === inviteCode || c.slug === channelId || c.id === channelId);
  if (!ch) return null;
  if (ch.visibility === "private" && ch.invite_code !== inviteCode && ch.owner_id !== meId) return { error: "Канал приватный. Нужна invite-ссылка." };
  const existing = jsonStore.get("channel_subscriptions", `${ch.id}_${meId}`);
  if (!existing) jsonStore.set("channel_subscriptions", `${ch.id}_${meId}`, { channel_id: ch.id, user_id: meId, role: ch.owner_id === meId ? "owner" : "subscriber", joined_at: now() });
  return publicChannel(ch, meId);
}

export function leaveChannel(channelId, meId) {
  const ch = jsonStore.get("channels", channelId) || jsonStore.find("channels", c => c.slug === channelId);
  if (!ch) return null;
  if (ch.owner_id === meId) return { error: "Владелец не может выйти: передай канал другому админу или удали канал." };
  jsonStore.delete("channel_subscriptions", `${ch.id}_${meId}`);
  return { ok: true };
}

export function setChannelRole({ channelId, actorId, userId, role }) {
  const ch = jsonStore.get("channels", channelId);
  if (!ch) return null;
  if (ch.owner_id !== actorId) return { error: "Роли может менять только владелец." };
  if (!["subscriber", "moderator", "admin"].includes(role)) return { error: "Недопустимая роль." };
  jsonStore.set("channel_subscriptions", `${channelId}_${userId}`, { channel_id: channelId, user_id: userId, role, joined_at: now(), updated_at: now() });
  return { ok: true, role };
}

export function createChannelPost({ channelId, authorId, text = "", mediaUrl = "", mediaType = "text", allowComments = true, isPinned = false }) {
  const ch = jsonStore.get("channels", channelId) || jsonStore.find("channels", c => c.slug === channelId);
  if (!ch) return null;
  const role = ch.owner_id === authorId ? "owner" : roleFor(ch.id, authorId);
  if (!role || !["owner", "admin"].includes(role)) return { error: "Публиковать могут только владелец или админ канала." };
  const post = { id: uid(), channel_id: ch.id, author_id: authorId, text: String(text || "").slice(0, 4000), media_url: mediaUrl, media_type: mediaType, views: 0, reactions: {}, comments_count: 0, allow_comments: allowComments !== false, is_pinned: !!isPinned, created_at: now(), updated_at: now() };
  jsonStore.set("channel_posts", post.id, post);
  jsonStore.update("channels", ch.id, { updated_at: now() });
  return post;
}

export function listChannelPosts(channelId, meId) {
  const ch = getChannel(channelId, meId);
  if (!ch || ch.locked) return [];
  return jsonStore.filter("channel_posts", p => p.channel_id === ch.id).sort((a,b)=>(b.is_pinned?1:0)-(a.is_pinned?1:0) || b.created_at-a.created_at);
}

export function toggleChannelPostPin({ postId, actorId }) {
  const post = jsonStore.get("channel_posts", postId);
  if (!post) return null;
  const ch = jsonStore.get("channels", post.channel_id);
  if (!ch) return null;
  const role = ch.owner_id === actorId ? "owner" : roleFor(ch.id, actorId);
  if (!["owner", "admin"].includes(role)) return { error: "Закреплять посты могут только владелец или админ канала." };
  const isPinned = !post.is_pinned;
  const updated = jsonStore.update("channel_posts", postId, { is_pinned: isPinned, updated_at: now() });
  jsonStore.update("channels", ch.id, { updated_at: now() });
  return updated;
}

export function updateChannelPost({ postId, actorId, patch = {} }) {
  const post = jsonStore.get("channel_posts", postId);
  if (!post) return null;
  const ch = jsonStore.get("channels", post.channel_id);
  if (!ch) return null;
  const role = ch.owner_id === actorId ? "owner" : roleFor(ch.id, actorId);
  if (!["owner", "admin"].includes(role)) return { error: "Редактировать посты могут только владелец или админ канала." };
  const next = {
    text: patch.text !== undefined ? String(patch.text || "").slice(0, 4000) : post.text,
    allow_comments: patch.allowComments !== undefined ? patch.allowComments !== false : post.allow_comments,
    updated_at: now(),
  };
  const updated = jsonStore.update("channel_posts", postId, next);
  jsonStore.update("channels", ch.id, { updated_at: now() });
  return updated;
}

export function deleteChannelPost({ postId, actorId }) {
  const post = jsonStore.get("channel_posts", postId);
  if (!post) return null;
  const ch = jsonStore.get("channels", post.channel_id);
  if (!ch) return null;
  const role = ch.owner_id === actorId ? "owner" : roleFor(ch.id, actorId);
  if (!["owner", "admin"].includes(role)) return { error: "Удалять посты могут только владелец или админ канала." };
  jsonStore.filter("post_reactions", r => r.post_id === postId)
    .forEach((reaction) => jsonStore.delete("post_reactions", `${reaction.post_id}_${reaction.user_id}_${reaction.reaction}`));
  jsonStore.filter("post_comments", comment => comment.post_id === postId)
    .forEach((comment) => jsonStore.delete("post_comments", comment.id));
  jsonStore.delete("channel_posts", postId);
  jsonStore.update("channels", ch.id, { updated_at: now() });
  return { ok: true, channelId: ch.id };
}

export function reactChannelPost({ postId, userId, reaction = "❤️" }) {
  const post = jsonStore.get("channel_posts", postId);
  if (!post) return null;
  const key = `${postId}_${userId}_${reaction}`;
  const existing = jsonStore.get("post_reactions", key);
  if (existing) jsonStore.delete("post_reactions", key); else jsonStore.set("post_reactions", key, { post_id: postId, user_id: userId, reaction, created_at: now() });
  const reactions = {};
  jsonStore.filter("post_reactions", r => r.post_id === postId).forEach(r => reactions[r.reaction] = (reactions[r.reaction] || 0) + 1);
  jsonStore.update("channel_posts", postId, { reactions });
  return { reactions, active: !existing };
}

export function commentChannelPost({ postId, userId, text }) {
  const post = jsonStore.get("channel_posts", postId);
  if (!post) return null;
  if (post.allow_comments === false) return { error: "Комментарии к этому посту закрыты." };
  const comment = { id: uid(), post_id: postId, user_id: userId, text: String(text || "").slice(0, 1200), created_at: now() };
  jsonStore.set("post_comments", comment.id, comment);
  jsonStore.update("channel_posts", postId, { comments_count: count("post_comments", c => c.post_id === postId) });
  return comment;
}
export function listPostComments(postId) { return jsonStore.filter("post_comments", c => c.post_id === postId).sort((a,b)=>a.created_at-b.created_at); }

export function listReels({ meId = null, category = "all", feed = "for-you", scope = "public" } = {}) {
  if (!jsonStore.getAll("reels").length) seedDemoReels();
  let reels = jsonStore.getAll("reels");
  if (scope === "mine") reels = reels.filter(r => r.author_id === meId);
  else reels = reels.filter(r => r.visibility === "public" || r.author_id === meId);
  if (feed === "following" || category === "following") {
    const followed = new Set(jsonStore.filter("follows", f => f.follower_id === meId).map(f => f.following_id));
    reels = reels.filter(r => followed.has(r.author_id));
  } else if (category && category !== "all") {
    reels = reels.filter(r => (r.categories || []).includes(category));
  }
  return reels.map(r => publicReel(r, meId)).sort((a,b)=>(b.score||0)-(a.score||0) || (b.created_at||0)-(a.created_at||0));
}

export function publicReel(r, meId) {
  return {
    ...r,
    likedByMe: !!jsonStore.get("reel_likes", `${r.id}_${meId}`),
    savedByMe: !!jsonStore.get("reel_saves", `${r.id}_${meId}`),
    commentsCount: count("reel_comments", c => c.reel_id === r.id),
  };
}

export function createReel({ authorId, videoUrl, coverUrl = "", caption = "", categories = [], visibility = "public", hashtags = [], channelId = null, allowComments = true }) {
  const cats = normalizeList(categories).filter(c => c !== "all" && c !== "following");
  const tags = normalizeList(hashtags).map(t => t.replace(/^#/, "")).filter(Boolean).slice(0, 12);
  const reel = { id: uid(), author_id: authorId, video_url: videoUrl, cover_url: coverUrl, caption: String(caption || "").slice(0, 2200), categories: cats.length ? cats : ["ai"], hashtags: tags, channel_id: channelId || null, visibility: visibility === "private" ? "private" : "public", allow_comments: allowComments !== false, likes: 0, comments: 0, shares: 0, saves: 0, views: 0, score: 100, created_at: now(), updated_at: now() };
  jsonStore.set("reels", reel.id, reel);
  return publicReel(reel, authorId);
}

export function interactReel({ reelId, userId, type, text = "" }) {
  const reel = jsonStore.get("reels", reelId);
  if (!reel) return null;
  if (type === "view") {
    const views = (reel.views || 0) + 1;
    jsonStore.update("reels", reelId, { views, score: (reel.score || 0) + 0.2 });
    return { views };
  }
  if (type === "like") {
    const key = `${reelId}_${userId}`; const existing = jsonStore.get("reel_likes", key);
    if (existing) jsonStore.delete("reel_likes", key); else jsonStore.set("reel_likes", key, { reel_id: reelId, user_id: userId, created_at: now() });
    const likes = count("reel_likes", l => l.reel_id === reelId);
    jsonStore.update("reels", reelId, { likes, score: (reel.score || 0) + (existing ? -2 : 2) });
    return { likes, active: !existing };
  }
  if (type === "save") {
    const key = `${reelId}_${userId}`; const existing = jsonStore.get("reel_saves", key);
    if (existing) jsonStore.delete("reel_saves", key); else jsonStore.set("reel_saves", key, { reel_id: reelId, user_id: userId, created_at: now() });
    const saves = count("reel_saves", l => l.reel_id === reelId);
    jsonStore.update("reels", reelId, { saves, score: (reel.score || 0) + (existing ? -3 : 3) });
    return { saves, active: !existing };
  }
  if (type === "share") {
    const shares = (reel.shares || 0) + 1;
    jsonStore.update("reels", reelId, { shares, score: (reel.score || 0) + 4 });
    return { shares, shareLink: `/r/${reelId}` };
  }
  if (type === "comment") {
    if (reel.allow_comments === false) return { error: "Комментарии закрыты." };
    const comment = { id: uid(), reel_id: reelId, user_id: userId, text: String(text || "").slice(0, 1000), created_at: now() };
    jsonStore.set("reel_comments", comment.id, comment);
    const comments = count("reel_comments", c => c.reel_id === reelId);
    jsonStore.update("reels", reelId, { comments, score: (reel.score || 0) + 5 });
    return { comment, comments };
  }
  return { error: "Неизвестное действие." };
}
export function listReelComments(reelId) { return jsonStore.filter("reel_comments", c => c.reel_id === reelId).sort((a,b)=>a.created_at-b.created_at); }

export function publicProfilePost(post, viewerId = null) {
  return {
    id: post.id,
    authorId: post.author_id,
    mediaUrl: post.media_url || "",
    mediaType: post.media_type || "image",
    caption: post.caption || "",
    likes: post.likes || 0,
    saves: count("profile_post_saves", save => save.post_id === post.id),
    commentsCount: count("profile_post_comments", c => c.post_id === post.id),
    likedByMe: !!jsonStore.get("profile_post_likes", `${post.id}_${viewerId}`),
    savedByMe: !!jsonStore.get("profile_post_saves", `${post.id}_${viewerId}`),
    createdAt: post.created_at,
  };
}

export function createProfilePost({ authorId, mediaUrl = "", mediaType = "image", caption = "" }) {
  if (!mediaUrl && !caption?.trim()) return { error: "Добавь фото или текст публикации." };
  const t = now();
  const post = {
    id: uid(),
    author_id: authorId,
    media_url: String(mediaUrl || ""),
    media_type: mediaType === "video" ? "video" : "image",
    caption: String(caption || "").slice(0, 2200),
    likes: 0,
    created_at: t,
    updated_at: t,
  };
  jsonStore.set("profile_posts", post.id, post);
  return publicProfilePost(post, authorId);
}

export function listProfilePosts({ userId, viewerId }) {
  return jsonStore
    .filter("profile_posts", post => String(post.author_id) === String(userId))
    .sort((a, b) => b.created_at - a.created_at)
    .map(post => publicProfilePost(post, viewerId));
}

export function updateProfilePost({ postId, userId, caption = "" }) {
  const post = jsonStore.get("profile_posts", postId);
  if (!post) return null;
  if (String(post.author_id) !== String(userId)) return { error: "Можно редактировать только свой пост." };
  const patch = { caption: String(caption || "").slice(0, 2200), updated_at: now() };
  const updated = jsonStore.update("profile_posts", postId, patch);
  return publicProfilePost(updated, userId);
}

export function deleteProfilePost({ postId, userId }) {
  const post = jsonStore.get("profile_posts", postId);
  if (!post) return null;
  if (String(post.author_id) !== String(userId)) return { error: "Можно удалить только свой пост." };
  const commentIds = jsonStore
    .filter("profile_post_comments", comment => comment.post_id === postId)
    .map(comment => comment.id);
  commentIds.forEach((commentId) => {
    jsonStore
      .filter("profile_comment_likes", like => like.comment_id === commentId)
      .forEach((like) => jsonStore.delete("profile_comment_likes", `${like.comment_id}_${like.user_id}`));
    jsonStore.delete("profile_post_comments", commentId);
  });
  jsonStore
    .filter("profile_post_likes", like => like.post_id === postId)
    .forEach((like) => jsonStore.delete("profile_post_likes", `${like.post_id}_${like.user_id}`));
  jsonStore
    .filter("profile_post_saves", save => save.post_id === postId)
    .forEach((save) => jsonStore.delete("profile_post_saves", `${save.post_id}_${save.user_id}`));
  jsonStore.delete("profile_posts", postId);
  return { id: postId, deleted: true };
}

export async function interactProfilePost({ postId, userId, type, text = "", parentId = "" }) {
  const post = jsonStore.get("profile_posts", postId);
  if (!post) return null;
  if (type === "like") {
    const key = `${postId}_${userId}`;
    const existing = jsonStore.get("profile_post_likes", key);
    if (existing) jsonStore.delete("profile_post_likes", key);
    else jsonStore.set("profile_post_likes", key, { post_id: postId, user_id: userId, created_at: now() });
    const likes = count("profile_post_likes", like => like.post_id === postId);
    jsonStore.update("profile_posts", postId, { likes, updated_at: now() });
    return { likes, active: !existing };
  }
  if (type === "save") {
    const key = `${postId}_${userId}`;
    const existing = jsonStore.get("profile_post_saves", key);
    if (existing) jsonStore.delete("profile_post_saves", key);
    else jsonStore.set("profile_post_saves", key, { post_id: postId, user_id: userId, created_at: now() });
    const saves = count("profile_post_saves", save => save.post_id === postId);
    jsonStore.update("profile_posts", postId, { updated_at: now() });
    return { saves, active: !existing };
  }
  if (type === "comment") {
    const author = await findUserById(Number(post.author_id));
    const follows = isFollowing(jsonStore, userId, post.author_id);
    if (!canCommentBySettings(author || {}, { viewerId: userId, ownerId: post.author_id, follows })) {
      return { error: "Автор ограничил комментарии." };
    }
    const parentKey = String(parentId || "").trim();
    const parent = parentKey ? jsonStore.get("profile_post_comments", parentKey) : null;
    if (parentKey && (!parent || String(parent.post_id) !== String(postId))) return { error: "Комментарий не найден." };
    const comment = {
      id: uid(),
      post_id: postId,
      user_id: userId,
      text: String(text || "").slice(0, 1000),
      parent_id: parent ? (parent.parent_id || parent.id) : "",
      created_at: now(),
    };
    jsonStore.set("profile_post_comments", comment.id, comment);
    return { comment, commentsCount: count("profile_post_comments", c => c.post_id === postId) };
  }
  return { error: "Неизвестное действие." };
}

export async function listProfilePostComments(postId, viewerId = null) {
  const post = jsonStore.get("profile_posts", postId);
  const rows = jsonStore
    .filter("profile_post_comments", comment => comment.post_id === postId)
    .sort((a, b) => a.created_at - b.created_at);
  const byId = new Map();
  for (const comment of rows) {
    const user = publicUser(await findUserById(Number(comment.user_id))) || {
      id: comment.user_id,
      username: `user${comment.user_id}`,
      displayName: `User ${comment.user_id}`,
      avatarUrl: "",
    };
    byId.set(comment.id, {
      id: comment.id,
      postId: comment.post_id,
      userId: comment.user_id,
      parentId: comment.parent_id || "",
      text: comment.text || "",
      createdAt: comment.created_at,
      user,
      mine: String(comment.user_id) === String(viewerId),
      likes: count("profile_comment_likes", like => like.comment_id === comment.id),
      likedByMe: !!jsonStore.get("profile_comment_likes", `${comment.id}_${viewerId}`),
      canDelete: String(comment.user_id) === String(viewerId) || String(post?.author_id) === String(viewerId),
      replies: [],
    });
  }
  const comments = [];
  for (const comment of byId.values()) {
    if (comment.parentId && byId.has(comment.parentId)) byId.get(comment.parentId).replies.push(comment);
    else comments.push(comment);
  }
  return comments;
}

export function deleteProfilePostComment({ commentId, userId }) {
  const comment = jsonStore.get("profile_post_comments", commentId);
  if (!comment) return null;
  const post = jsonStore.get("profile_posts", comment.post_id);
  const canDelete = String(comment.user_id) === String(userId) || String(post?.author_id) === String(userId);
  if (!canDelete) return { error: "Нельзя удалить этот комментарий." };
  const ids = jsonStore
    .filter("profile_post_comments", item => item.id === commentId || item.parent_id === commentId)
    .map(item => item.id);
  ids.forEach((id) => {
    jsonStore
      .filter("profile_comment_likes", like => like.comment_id === id)
      .forEach((like) => jsonStore.delete("profile_comment_likes", `${like.comment_id}_${like.user_id}`));
    jsonStore.delete("profile_post_comments", id);
  });
  if (post) jsonStore.update("profile_posts", post.id, { updated_at: now() });
  return {
    postId: comment.post_id,
    commentsCount: count("profile_post_comments", c => c.post_id === comment.post_id),
  };
}

export function toggleProfilePostCommentLike({ commentId, userId }) {
  const comment = jsonStore.get("profile_post_comments", commentId);
  if (!comment) return null;
  const key = `${commentId}_${userId}`;
  const existing = jsonStore.get("profile_comment_likes", key);
  if (existing) jsonStore.delete("profile_comment_likes", key);
  else jsonStore.set("profile_comment_likes", key, { comment_id: commentId, user_id: userId, created_at: now() });
  return {
    commentId,
    postId: comment.post_id,
    likes: count("profile_comment_likes", like => like.comment_id === commentId),
    active: !existing,
  };
}

export function createStory({ authorId, mediaUrl, mediaType = "image", caption = "" }) {
  if (!mediaUrl) return { error: "Нужен файл для истории." };
  const t = now();
  const story = {
    id: uid(),
    author_id: authorId,
    media_url: String(mediaUrl),
    media_type: mediaType === "video" ? "video" : "image",
    caption: String(caption || "").slice(0, 280),
    views: 0,
    created_at: t,
    expires_at: t + 24 * 60 * 60 * 1000,
  };
  jsonStore.set("stories", story.id, story);
  return publicStory(story, authorId);
}

export function publicStory(story, viewerId = null) {
  return {
    id: story.id,
    authorId: story.author_id,
    mediaUrl: story.media_url,
    mediaType: story.media_type || "image",
    caption: story.caption || "",
    views: story.views || 0,
    createdAt: story.created_at,
    expiresAt: story.expires_at,
    viewedByMe: !!jsonStore.get("story_views", `${story.id}_${viewerId}`),
  };
}

export function listStories({ userId = null, viewerId = null } = {}) {
  const t = now();
  return jsonStore
    .filter("stories", story => story.expires_at > t && (!userId || String(story.author_id) === String(userId)))
    .sort((a, b) => b.created_at - a.created_at)
    .map(story => publicStory(story, viewerId));
}

export function listStoryArchive({ userId, viewerId = null } = {}) {
  return jsonStore
    .filter("stories", story => String(story.author_id) === String(userId))
    .sort((a, b) => b.created_at - a.created_at)
    .map(story => ({
      ...publicStory(story, viewerId),
      archived: story.expires_at <= now(),
    }));
}

export async function viewStory({ storyId, viewerId }) {
  const story = jsonStore.get("stories", storyId);
  if (!story || story.expires_at <= now()) return null;
  const author = await findUserById(Number(story.author_id));
  const follows = isFollowing(jsonStore, viewerId, story.author_id);
  if (!canViewStoriesBySettings(author || {}, { viewerId, ownerId: story.author_id, follows })) return null;
  const key = `${storyId}_${viewerId}`;
  if (!jsonStore.get("story_views", key)) {
    jsonStore.set("story_views", key, { story_id: storyId, user_id: viewerId, viewed_at: now() });
    jsonStore.update("stories", storyId, { views: (story.views || 0) + 1 });
  }
  return publicStory(jsonStore.get("stories", storyId), viewerId);
}

function storyHighlightStories(highlight, viewerId = null) {
  return (highlight.story_ids || [])
    .map((storyId) => jsonStore.get("stories", storyId))
    .filter((story) => story && String(story.author_id) === String(highlight.owner_id))
    .map((story) => publicStory(story, viewerId));
}

export function publicStoryHighlight(highlight, viewerId = null) {
  const stories = storyHighlightStories(highlight, viewerId);
  const cover = stories.find((story) => String(story.id) === String(highlight.cover_story_id)) || stories[0] || null;
  return {
    id: highlight.id,
    ownerId: highlight.owner_id,
    title: highlight.title || "Актуальное",
    coverStoryId: cover?.id || null,
    coverUrl: cover?.mediaUrl || "",
    coverType: cover?.mediaType || "image",
    storiesCount: stories.length,
    stories,
    createdAt: highlight.created_at,
    updatedAt: highlight.updated_at,
  };
}

export function listStoryHighlights({ userId, viewerId = null } = {}) {
  return jsonStore
    .filter("story_highlights", highlight => String(highlight.owner_id) === String(userId))
    .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
    .map((highlight) => publicStoryHighlight(highlight, viewerId))
    .filter((highlight) => highlight.storiesCount > 0);
}

export function createStoryHighlight({ ownerId, title = "", storyIds = [] }) {
  const ids = normalizeList(storyIds);
  const stories = ids
    .map((storyId) => jsonStore.get("stories", storyId))
    .filter((story) => story && String(story.author_id) === String(ownerId));
  const uniqueIds = [...new Set(stories.map((story) => story.id))];
  if (!uniqueIds.length) return { error: "Выбери хотя бы одну свою историю." };
  const t = now();
  const highlight = {
    id: uid(),
    owner_id: ownerId,
    title: String(title || "Актуальное").trim().slice(0, 48) || "Актуальное",
    story_ids: uniqueIds,
    cover_story_id: uniqueIds[0],
    created_at: t,
    updated_at: t,
  };
  jsonStore.set("story_highlights", highlight.id, highlight);
  return publicStoryHighlight(highlight, ownerId);
}

export function deleteStoryHighlight({ highlightId, ownerId }) {
  const highlight = jsonStore.get("story_highlights", highlightId);
  if (!highlight) return { error: "Актуальное не найдено" };
  if (String(highlight.owner_id) !== String(ownerId)) return { error: "Можно удалить только своё актуальное" };
  jsonStore.delete("story_highlights", highlightId);
  return { ok: true, id: highlightId };
}

export function followUser({ followerId, followingId }) {
  if (!followingId || followerId === followingId) return { error: "Нельзя подписаться на себя." };
  const key = `${followerId}_${followingId}`;
  const existing = jsonStore.get("follows", key);
  if (existing) jsonStore.delete("follows", key); else jsonStore.set("follows", key, { follower_id: followerId, following_id: followingId, created_at: now() });
  return { following: !existing, followersCount: count("follows", f => f.following_id === followingId) };
}

export async function listFollowUsers({ userId, viewerId, type = "followers" }) {
  const rows = jsonStore
    .filter("follows", follow => type === "following"
      ? String(follow.follower_id) === String(userId)
      : String(follow.following_id) === String(userId))
    .sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  const users = [];
  for (const row of rows) {
    const targetId = type === "following" ? row.following_id : row.follower_id;
    const user = publicUser(await findUserById(Number(targetId)));
    if (user) {
      users.push({
        ...user,
        isFollowing: !!jsonStore.get("follows", `${viewerId}_${user.id}`),
      });
    }
  }
  return users;
}

export async function getSocialProfile({ userId, viewerId }) {
  const rawUser = await findUserById(Number(userId));
  const userSettings = normalizeUserPrivacySettings(rawUser || {});
  const follows = isFollowing(jsonStore, viewerId, userId);
  const isMe = String(userId) === String(viewerId);
  const canViewProfile = canViewProfileBySettings(userSettings, { viewerId, ownerId: userId, follows });
  const canViewStories = canViewStoriesBySettings(userSettings, { viewerId, ownerId: userId, follows });
  const user = publicUser(rawUser, { includeSettings: isMe }) || { id: userId, username: `user${userId}`, displayName: `User ${userId}`, avatarUrl: "", bio: "" };
  if (!canViewProfile) user.avatarUrl = "";
  const followersCount = count("follows", f => f.following_id === userId);
  const followingCount = count("follows", f => f.follower_id === userId);
  if (!canViewProfile) {
    return {
      userId,
      user,
      isMe,
      locked: true,
      lockReason: userSettings.profileVisibility === "followers" ? "Профиль доступен подписчикам" : "Профиль закрыт",
      followersCount,
      followingCount,
      postsCount: 0,
      reelsCount: 0,
      channelsCount: 0,
      storiesCount: 0,
      savedCount: 0,
      isFollowing: follows,
      posts: [],
      reels: [],
      channels: [],
      stories: [],
      highlights: [],
      savedPosts: [],
      savedReels: [],
    };
  }
  const reels = jsonStore.filter("reels", r => r.author_id === userId && (r.visibility === "public" || userId === viewerId));
  const channels = jsonStore.filter("channels", ch => ch.owner_id === userId).map(ch => publicChannel(ch, viewerId));
  const stories = canViewStories ? listStories({ userId, viewerId }) : [];
  const highlights = canViewStories ? listStoryHighlights({ userId, viewerId }) : [];
  const posts = listProfilePosts({ userId, viewerId });
  const savedPosts = String(userId) === String(viewerId)
    ? jsonStore
      .filter("profile_post_saves", save => String(save.user_id) === String(viewerId))
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
      .map(save => jsonStore.get("profile_posts", save.post_id))
      .filter(Boolean)
      .map(post => publicProfilePost(post, viewerId))
    : [];
  const savedReels = String(userId) === String(viewerId)
    ? jsonStore
      .filter("reel_saves", save => String(save.user_id) === String(viewerId))
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
      .map(save => jsonStore.get("reels", save.reel_id))
      .filter(Boolean)
      .map(reel => publicReel(reel, viewerId))
    : [];
  return {
    userId,
    user,
    isMe,
    locked: false,
    followersCount,
    followingCount,
    postsCount: posts.length,
    reelsCount: reels.length,
    channelsCount: channels.length,
    storiesCount: stories.length,
    savedCount: savedPosts.length + savedReels.length,
    isFollowing: follows,
    posts,
    reels: reels.map(r => publicReel(r, viewerId)),
    channels,
    stories,
    highlights,
    savedPosts,
    savedReels,
  };
}

export function creatorIdeas({ topic = "", format = "reel" }) {
  const clean = String(topic || "LoveAI").trim() || "LoveAI";
  if (format === "channel") return {
    title: `Канал про ${clean}`,
    description: `Короткие посты, новости и авторские мысли про ${clean}.`,
    post: `🔥 Сегодня в мире ${clean}: 3 мысли, которые стоит сохранить.\n\n1. Что изменилось\n2. Почему это важно\n3. Что попробовать самому`,
    tags: ["новости", "обзор", "loveai"]
  };
  return {
    hook: `Ты не поверишь, как ${clean} меняет всё за 10 секунд`,
    caption: `${clean}: коротко, красиво и по делу. Что думаешь?`,
    script: [`0-2 сек: сильный визуальный хук`, `3-8 сек: покажи проблему`, `9-18 сек: решение или вау-момент`, `19-25 сек: вывод и вопрос`],
    hashtags: ["loveai", "fyp", clean.toLowerCase().replace(/\s+/g, "")].slice(0, 5)
  };
}

export function seedDemoChannels() {
  if (jsonStore.getAll("channels").length) return;
  const demoOwner = "demo";
  const a = createChannel({ ownerId: demoOwner, title: "LoveAI News", description: "обновления нейросети, фичи и промпты", visibility: "public" });
  const b = createChannel({ ownerId: demoOwner, title: "Gaming Universe", description: "игры, мемы, клипы и турниры", visibility: "public" });
  createChannelPost({ channelId: a.id, authorId: demoOwner, text: "Добро пожаловать в LoveAI News. Здесь будут релизы, AI-фишки и идеи для соцсети." });
  createChannelPost({ channelId: b.id, authorId: demoOwner, text: "Сегодня обсуждаем лучшие игровые моменты недели 🎮" });
}

export function seedDemoReels() {
  if (jsonStore.getAll("reels").length) return;
  const t = now();
  [
    ["AI сделал бит за 30 секунд", ["ai", "music"], ["loveai", "music"]],
    ["Игровой момент дня", ["games"], ["gaming", "clip"]],
    ["Новый dark love трек", ["music"], ["music", "mood"]],
    ["Технологии будущего", ["tech", "ai"], ["tech", "future"]],
    ["Мем про программиста ночью", ["memes", "tech"], ["memes", "code"]]
  ].forEach((x,i)=> { const id = uid(); jsonStore.set("reels", id, { id, author_id: `creator${i+1}`, video_url: "", cover_url: "", caption: x[0], categories: x[1], hashtags: x[2], visibility: "public", allow_comments: true, likes: 12+i*31, comments: i*3, shares: i, saves: i*2, views: 200+i*130, score: 100-i, created_at: t-i*10000, updated_at: t-i*10000 }); });
}

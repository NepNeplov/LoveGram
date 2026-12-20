/**
 * store.js — Conversations / members / messages data layer.
 * Dual mode: PostgreSQL or JSON file storage (see db.js).
 */

import { isDbAvailable, query, getOne, getMany, jsonStore } from "./db.js";
import { findUserById, publicUser } from "./auth.js";
import { missingUserPrivacyPatch } from "./privacy.js";
import { uid } from "./util.js";

export const postgresStorageMigrations = [
  "ALTER TABLE conversations ADD COLUMN IF NOT EXISTS avatar_url TEXT",
  "ALTER TABLE conversations ADD COLUMN IF NOT EXISTS is_bot_chat BOOLEAN DEFAULT FALSE",
  "ALTER TABLE conversations ADD COLUMN IF NOT EXISTS archived_at BIGINT",
  "ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pinned_message_id VARCHAR(32)",
  "ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pinned_at BIGINT",
  "ALTER TABLE conversations ADD COLUMN IF NOT EXISTS created_by INT REFERENCES users(id) ON DELETE SET NULL",
  "ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_message_at BIGINT",
  "ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS role VARCHAR(10) DEFAULT 'member'",
  "ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS joined_at BIGINT DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000",
  "ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS last_read_at BIGINT DEFAULT 0",
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS type VARCHAR(10) DEFAULT 'text'",
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS content TEXT",
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS file_url TEXT",
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS file_name TEXT",
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS file_size INT",
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id VARCHAR(32)",
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at BIGINT",
  "ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_at BIGINT",
  `CREATE TABLE IF NOT EXISTS message_reactions (
    message_id VARCHAR(32) NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reaction   VARCHAR(16) NOT NULL,
    created_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000,
    PRIMARY KEY (message_id, user_id, reaction)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_msg_reactions_msg ON message_reactions(message_id)",
  "CREATE INDEX IF NOT EXISTS idx_conversations_lm ON conversations(last_message_at DESC)",
];

/* ══════════════════════════════════════
   CONVERSATIONS
══════════════════════════════════════ */

export async function ensureStorageSchema() {
  await ensureUserPrivacySchema();
  if (!isDbAvailable()) return;
  for (const statement of postgresStorageMigrations) {
    await query(statement);
  }
}

async function ensureUserPrivacySchema() {
  if (!isDbAvailable()) {
    const users = jsonStore.getAll("users");
    users.forEach((user) => {
      const patch = missingUserPrivacyPatch(user);
      if (Object.keys(patch).length) jsonStore.update("users", user.id, patch);
    });
    return;
  }

  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_visibility VARCHAR(16) DEFAULT 'everyone'");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_visibility VARCHAR(16) DEFAULT 'everyone'");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS stories_visibility VARCHAR(16) DEFAULT 'followers'");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS online_visibility VARCHAR(16) DEFAULT 'everyone'");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS message_privacy VARCHAR(16) DEFAULT 'everyone'");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS comments_privacy VARCHAR(16) DEFAULT 'everyone'");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS allow_search BOOLEAN DEFAULT TRUE");
}

export async function getConversationById(id) {
  if (isDbAvailable()) return getOne("SELECT * FROM conversations WHERE id=$1", [id]);
  return jsonStore.get("conversations", id);
}

export async function getMembers(conversationId) {
  if (isDbAvailable()) {
    return getMany(
      `SELECT cm.*, u.username, u.display_name, u.avatar_url, u.is_bot, u.status, u.last_seen
       FROM conversation_members cm JOIN users u ON u.id = cm.user_id
       WHERE cm.conversation_id=$1`,
      [conversationId]
    );
  }
  const rows = jsonStore.filter("members", m => m.conversation_id === conversationId);
  const out = [];
  for (const m of rows) {
    const u = await findUserById(m.user_id);
    if (u) out.push({ ...m, username: u.username, display_name: u.display_name, avatar_url: u.avatar_url, is_bot: u.is_bot, status: u.status, last_seen: u.last_seen });
  }
  return out;
}

export async function isMember(conversationId, userId) {
  if (isDbAvailable()) {
    const r = await getOne("SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2", [conversationId, userId]);
    return !!r;
  }
  return !!jsonStore.get("members", `${conversationId}_${userId}`);
}

export async function addMember(conversationId, userId, role = "member") {
  if (isDbAvailable()) {
    await query(
      `INSERT INTO conversation_members(conversation_id,user_id,role,joined_at,last_read_at)
       VALUES($1,$2,$3,$4,$4) ON CONFLICT DO NOTHING`,
      [conversationId, userId, role, Date.now()]
    );
    return;
  }
  jsonStore.set("members", `${conversationId}_${userId}`, {
    conversation_id: conversationId, user_id: userId, role,
    joined_at: Date.now(), last_read_at: Date.now(),
  });
}

export async function removeMember(conversationId, userId) {
  if (isDbAvailable()) {
    await query("DELETE FROM conversation_members WHERE conversation_id=$1 AND user_id=$2", [conversationId, userId]);
    return;
  }
  jsonStore.delete("members", `${conversationId}_${userId}`);
}

export async function updateMemberRole(conversationId, userId, role) {
  if (isDbAvailable()) {
    await query("UPDATE conversation_members SET role=$1 WHERE conversation_id=$2 AND user_id=$3", [role, conversationId, userId]);
    return;
  }
  const key = `${conversationId}_${userId}`;
  const m = jsonStore.get("members", key);
  if (m) jsonStore.set("members", key, { ...m, role });
}

export async function updateLastRead(conversationId, userId, ts = Date.now()) {
  if (isDbAvailable()) {
    await query("UPDATE conversation_members SET last_read_at=$1 WHERE conversation_id=$2 AND user_id=$3", [ts, conversationId, userId]);
    return;
  }
  const key = `${conversationId}_${userId}`;
  const m = jsonStore.get("members", key);
  if (m) jsonStore.set("members", key, { ...m, last_read_at: ts });
}

/* Find an existing 1:1 conversation between two users (order-independent) */
export async function findDirectConversation(userA, userB) {
  if (isDbAvailable()) {
    return getOne(
      `SELECT c.* FROM conversations c
       WHERE c.type='direct' AND EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id=c.id AND user_id=$1)
                             AND EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id=c.id AND user_id=$2)`,
      [userA, userB]
    );
  }
  const convs = jsonStore.filter("conversations", c => c.type === "direct");
  for (const c of convs) {
    const mems = jsonStore.filter("members", m => m.conversation_id === c.id).map(m => m.user_id);
    if (mems.includes(userA) && mems.includes(userB)) return c;
  }
  return null;
}

export async function findDirectConversations(userA, userB, { isBotChat } = {}) {
  if (isDbAvailable()) {
    const botFilter = isBotChat === undefined ? "" : " AND c.is_bot_chat=$3";
    const params = isBotChat === undefined ? [userA, userB] : [userA, userB, !!isBotChat];
    return getMany(
      `SELECT c.* FROM conversations c
       WHERE c.type='direct'${botFilter}
         AND EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id=c.id AND user_id=$1)
         AND EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id=c.id AND user_id=$2)
       ORDER BY COALESCE(c.last_message_at,c.created_at) DESC`,
      params
    );
  }
  const convs = jsonStore.filter("conversations", c =>
    c.type === "direct" && (isBotChat === undefined || !!c.is_bot_chat === !!isBotChat)
  );
  return convs
    .filter((c) => {
      const mems = jsonStore.filter("members", m => m.conversation_id === c.id).map(m => m.user_id);
      return mems.includes(userA) && mems.includes(userB);
    })
    .sort((a, b) => (b.last_message_at || b.created_at || 0) - (a.last_message_at || a.created_at || 0));
}

export async function deleteConversation(conversationId) {
  if (isDbAvailable()) {
    await query("DELETE FROM conversations WHERE id=$1", [conversationId]);
    return;
  }
  const messages = jsonStore.filter("messages", m => m.conversation_id === conversationId);
  messages.forEach((message) => {
    jsonStore.filter("message_reactions", r => r.message_id === message.id)
      .forEach((reaction) => jsonStore.delete("message_reactions", `${reaction.message_id}_${reaction.user_id}_${reaction.reaction}`));
    jsonStore.delete("messages", message.id);
  });
  jsonStore.filter("members", m => m.conversation_id === conversationId)
    .forEach((member) => jsonStore.delete("members", `${member.conversation_id}_${member.user_id}`));
  jsonStore.delete("conversations", conversationId);
}

export async function createConversation({ type, title, createdBy, memberIds, isBotChat = false }) {
  const id = uid();
  const now = Date.now();
  if (isDbAvailable()) {
    await query(
      `INSERT INTO conversations(id,type,title,is_bot_chat,created_by,created_at,last_message_at,archived_at)
       VALUES($1,$2,$3,$4,$5,$6,$6,NULL)`,
      [id, type, title || null, isBotChat, createdBy, now]
    );
  } else {
    jsonStore.set("conversations", id, {
      id, type, title: title || null, is_bot_chat: isBotChat,
      archived_at: null, created_by: createdBy, created_at: now, last_message_at: now,
    });
  }
  for (const uidM of memberIds) {
    await addMember(id, uidM, uidM === createdBy ? "owner" : "member");
  }
  return getConversationById(id);
}

export async function getOrCreateDirectConversation(userA, userB, { isBotChat = false } = {}) {
  const existing = await findDirectConversation(userA, userB);
  if (existing) return existing;
  return createConversation({ type: "direct", title: null, createdBy: userA, memberIds: [userA, userB], isBotChat });
}

export async function getOrCreateLoveAiConversation(userId, botId) {
  const matches = await findDirectConversations(userId, botId, { isBotChat: true });
  if (matches.length) return matches[0];
  return createConversation({ type: "direct", title: null, createdBy: userId, memberIds: [userId, botId], isBotChat: true });
}

export async function touchConversation(conversationId, ts = Date.now()) {
  if (isDbAvailable()) {
    await query("UPDATE conversations SET last_message_at=$1 WHERE id=$2", [ts, conversationId]);
    return;
  }
  const c = jsonStore.get("conversations", conversationId);
  if (c) jsonStore.set("conversations", conversationId, { ...c, last_message_at: ts });
}

export async function updateConversation(conversationId, patch) {
  if (isDbAvailable()) {
    const fields = Object.keys(patch).map((k, i) => `${k}=$${i + 2}`).join(",");
    await query(`UPDATE conversations SET ${fields} WHERE id=$1`, [conversationId, ...Object.values(patch)]);
    return getConversationById(conversationId);
  }
  return jsonStore.update("conversations", conversationId, patch);
}

export async function setPinnedMessage(conversationId, messageId = null) {
  const patch = messageId
    ? { pinned_message_id: messageId, pinned_at: Date.now() }
    : { pinned_message_id: null, pinned_at: null };
  await updateConversation(conversationId, patch);
  return getPinnedMessage(conversationId);
}

export async function getPinnedMessage(conversationId, userId = null) {
  const conv = await getConversationById(conversationId);
  if (!conv?.pinned_message_id) return null;
  const message = await getMessageById(conv.pinned_message_id);
  if (!message || message.deleted_at) return null;
  const withReactions = await withMessageReactions(message, userId);
  return shapeMessage(withReactions);
}

/* ── List all conversations for a user, with preview + unread count ── */
export async function getConversationsForUser(userId) {
  let memberRows;
  if (isDbAvailable()) {
    memberRows = await getMany("SELECT * FROM conversation_members WHERE user_id=$1", [userId]);
  } else {
    memberRows = jsonStore.filter("members", m => m.user_id === userId);
  }

  const result = [];
  for (const mem of memberRows) {
    const conv = await getConversationById(mem.conversation_id);
    if (!conv) continue;
    const members = await getMembers(conv.id);
    const lastMsg = await getLastMessage(conv.id);
    const unread = await countUnread(conv.id, userId, mem.last_read_at || 0);
    const lastSender = lastMsg ? members.find(m => m.user_id === lastMsg.sender_id) : null;

    let displayTitle = conv.title;
    let displayAvatar = conv.avatar_url;
    let otherUser = null;
    if (conv.type === "direct") {
      const other = members.find(m => m.user_id !== userId);
      if (other) {
        otherUser = publicUser({
          id: other.user_id, username: other.username, display_name: other.display_name,
          avatar_url: other.avatar_url, is_bot: other.is_bot, status: other.status, last_seen: other.last_seen,
        });
        displayTitle = conv.is_bot_chat && conv.title ? conv.title : (other.display_name || other.username);
        displayAvatar = other.avatar_url;
      }
    }

    result.push({
      id: conv.id,
      type: conv.type,
      title: displayTitle || "Група",
      avatarUrl: displayAvatar || "",
      isBotChat: !!conv.is_bot_chat,
      archivedAt: conv.archived_at || null,
      otherUser,
      memberCount: members.length,
      myRole: mem.role,
      lastMessage: lastMsg ? shapeMessage(lastMsg) : null,
      lastMessageSender: lastSender ? publicUser({
        id: lastSender.user_id,
        username: lastSender.username,
        display_name: lastSender.display_name,
        avatar_url: lastSender.avatar_url,
        is_bot: lastSender.is_bot,
        status: lastSender.status,
        last_seen: lastSender.last_seen,
      }) : null,
      lastMessageSenderName: lastSender ? (lastSender.display_name || lastSender.username || "") : "",
      unreadCount: unread,
      updatedAt: conv.last_message_at || conv.created_at,
    });
  }

  result.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return result;
}

/* ══════════════════════════════════════
   MESSAGES
══════════════════════════════════════ */

export function shapeMessage(m) {
  if (!m) return null;
  return {
    id: m.id,
    conversationId: m.conversation_id,
    senderId: m.sender_id,
    type: m.type || "text",
    content: m.deleted_at ? "" : (m.content || ""),
    fileUrl: m.deleted_at ? null : (m.file_url || null),
    fileName: m.file_name || null,
    fileSize: m.file_size || null,
    replyToId: m.reply_to_id || null,
    editedAt: m.edited_at || null,
    deleted: !!m.deleted_at,
    reactions: m.reactions || {},
    myReactions: m.myReactions || [],
    createdAt: m.created_at,
  };
}

export async function withMessageReactions(rows, userId) {
  const list = Array.isArray(rows) ? rows : [rows];
  const shaped = [];
  for (const message of list) {
    if (!message) {
      shaped.push(message);
      continue;
    }
    const summary = await getMessageReactionsSummary(message.id, userId);
    shaped.push({ ...message, ...summary });
  }
  return Array.isArray(rows) ? shaped : shaped[0];
}

export async function getMessageReactionsSummary(messageId, userId) {
  let rows;
  if (isDbAvailable()) {
    rows = await getMany("SELECT * FROM message_reactions WHERE message_id=$1", [messageId]);
  } else {
    rows = jsonStore.filter("message_reactions", r => r.message_id === messageId);
  }
  const reactions = {};
  const myReactions = [];
  rows.forEach((row) => {
    reactions[row.reaction] = (reactions[row.reaction] || 0) + 1;
    if (String(row.user_id) === String(userId)) myReactions.push(row.reaction);
  });
  return { reactions, myReactions };
}

export async function reactMessage({ messageId, userId, reaction = "❤️" }) {
  const allowed = new Set(["❤️", "👍", "😂", "😮", "😢", "🔥"]);
  const cleanReaction = allowed.has(reaction) ? reaction : "❤️";
  const key = `${messageId}_${userId}_${cleanReaction}`;

  if (isDbAvailable()) {
    const existing = await getOne(
      "SELECT 1 FROM message_reactions WHERE message_id=$1 AND user_id=$2 AND reaction=$3",
      [messageId, userId, cleanReaction]
    );
    if (existing) {
      await query("DELETE FROM message_reactions WHERE message_id=$1 AND user_id=$2 AND reaction=$3", [messageId, userId, cleanReaction]);
    } else {
      await query(
        "INSERT INTO message_reactions(message_id,user_id,reaction,created_at) VALUES($1,$2,$3,$4)",
        [messageId, userId, cleanReaction, Date.now()]
      );
    }
  } else {
    const existing = jsonStore.get("message_reactions", key);
    if (existing) jsonStore.delete("message_reactions", key);
    else jsonStore.set("message_reactions", key, {
      message_id: messageId,
      user_id: userId,
      reaction: cleanReaction,
      created_at: Date.now(),
    });
  }

  const message = await getMessageById(messageId);
  return withMessageReactions(message, userId);
}

export async function createMessage({ conversationId, senderId, type = "text", content = "", fileUrl = null, fileName = null, fileSize = null, replyToId = null }) {
  const id = uid();
  const now = Date.now();
  if (isDbAvailable()) {
    await query(
      `INSERT INTO messages(id,conversation_id,sender_id,type,content,file_url,file_name,file_size,reply_to_id,created_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, conversationId, senderId, type, content, fileUrl, fileName, fileSize, replyToId, now]
    );
  } else {
    jsonStore.set("messages", id, {
      id, conversation_id: conversationId, sender_id: senderId, type, content,
      file_url: fileUrl, file_name: fileName, file_size: fileSize, reply_to_id: replyToId,
      created_at: now,
    });
  }
  await touchConversation(conversationId, now);
  return getMessageById(id);
}

export async function getMessageById(id) {
  if (isDbAvailable()) return getOne("SELECT * FROM messages WHERE id=$1", [id]);
  return jsonStore.get("messages", id);
}

export async function getMessages(conversationId, { before, limit = 50 } = {}) {
  if (isDbAvailable()) {
    if (before) {
      return (await getMany(
        "SELECT * FROM messages WHERE conversation_id=$1 AND created_at<$2 ORDER BY created_at DESC LIMIT $3",
        [conversationId, before, limit]
      )).reverse();
    }
    return (await getMany(
      "SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT $2",
      [conversationId, limit]
    )).reverse();
  }
  let rows = jsonStore.filter("messages", m => m.conversation_id === conversationId);
  rows.sort((a, b) => a.created_at - b.created_at);
  if (before) rows = rows.filter(m => m.created_at < before);
  return rows.slice(-limit);
}

export async function searchMessages(conversationId, q, { limit = 50 } = {}) {
  const term = String(q || "").trim();
  if (!term) return [];
  const cappedLimit = Math.min(Number(limit) || 50, 100);

  if (isDbAvailable()) {
    return getMany(
      `SELECT * FROM messages
       WHERE conversation_id=$1
         AND deleted_at IS NULL
         AND content ILIKE $2
       ORDER BY created_at DESC
       LIMIT $3`,
      [conversationId, `%${term}%`, cappedLimit]
    );
  }

  const needle = term.toLowerCase();
  return jsonStore
    .filter("messages", (message) =>
      message.conversation_id === conversationId
      && !message.deleted_at
      && String(message.content || "").toLowerCase().includes(needle)
    )
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, cappedLimit);
}

export async function getLastMessage(conversationId) {
  if (isDbAvailable()) {
    return getOne("SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT 1", [conversationId]);
  }
  const rows = jsonStore.filter("messages", m => m.conversation_id === conversationId);
  if (!rows.length) return null;
  return rows.reduce((a, b) => (a.created_at > b.created_at ? a : b));
}

export async function countUnread(conversationId, userId, sinceTs) {
  if (isDbAvailable()) {
    const r = await getOne(
      "SELECT COUNT(*)::int AS c FROM messages WHERE conversation_id=$1 AND created_at>$2 AND sender_id IS DISTINCT FROM $3 AND deleted_at IS NULL",
      [conversationId, sinceTs || 0, userId]
    );
    return r?.c || 0;
  }
  return jsonStore.filter("messages", m =>
    m.conversation_id === conversationId && m.created_at > (sinceTs || 0) && m.sender_id !== userId && !m.deleted_at
  ).length;
}

export async function editMessage(id, content) {
  const now = Date.now();
  if (isDbAvailable()) {
    await query("UPDATE messages SET content=$1, edited_at=$2 WHERE id=$3", [content, now, id]);
  } else {
    const m = jsonStore.get("messages", id);
    if (m) jsonStore.set("messages", id, { ...m, content, edited_at: now });
  }
  return getMessageById(id);
}

export async function deleteMessage(id) {
  const now = Date.now();
  if (isDbAvailable()) {
    await query("UPDATE messages SET deleted_at=$1, content='' WHERE id=$2", [now, id]);
  } else {
    const m = jsonStore.get("messages", id);
    if (m) jsonStore.set("messages", id, { ...m, deleted_at: now, content: "" });
  }
  return getMessageById(id);
}

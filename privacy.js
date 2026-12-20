export const privacyModes = ["everyone", "followers", "nobody"];

export const defaultUserPrivacySettings = {
  profileVisibility: "everyone",
  avatarVisibility: "everyone",
  storiesVisibility: "followers",
  onlineVisibility: "everyone",
  messagePrivacy: "everyone",
  commentsPrivacy: "everyone",
  allowSearch: true,
};

export const privacyColumns = {
  profileVisibility: "profile_visibility",
  avatarVisibility: "avatar_visibility",
  storiesVisibility: "stories_visibility",
  onlineVisibility: "online_visibility",
  messagePrivacy: "message_privacy",
  commentsPrivacy: "comments_privacy",
  allowSearch: "allow_search",
};

function normalizePrivacyMode(value, fallback = "everyone") {
  return privacyModes.includes(value) ? value : fallback;
}

function readRecordValue(record = {}, camelKey) {
  const snakeKey = privacyColumns[camelKey];
  return record[camelKey] ?? record[snakeKey];
}

export function normalizeUserPrivacySettings(raw = {}) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    profileVisibility: normalizePrivacyMode(readRecordValue(source, "profileVisibility"), defaultUserPrivacySettings.profileVisibility),
    avatarVisibility: normalizePrivacyMode(readRecordValue(source, "avatarVisibility"), defaultUserPrivacySettings.avatarVisibility),
    storiesVisibility: normalizePrivacyMode(readRecordValue(source, "storiesVisibility"), defaultUserPrivacySettings.storiesVisibility),
    onlineVisibility: normalizePrivacyMode(readRecordValue(source, "onlineVisibility"), defaultUserPrivacySettings.onlineVisibility),
    messagePrivacy: normalizePrivacyMode(readRecordValue(source, "messagePrivacy"), defaultUserPrivacySettings.messagePrivacy),
    commentsPrivacy: normalizePrivacyMode(readRecordValue(source, "commentsPrivacy"), defaultUserPrivacySettings.commentsPrivacy),
    allowSearch: readRecordValue(source, "allowSearch") !== false,
  };
}

export function userPrivacyDbPatch(settings = {}) {
  const normalized = normalizeUserPrivacySettings(settings);
  return {
    profile_visibility: normalized.profileVisibility,
    avatar_visibility: normalized.avatarVisibility,
    stories_visibility: normalized.storiesVisibility,
    online_visibility: normalized.onlineVisibility,
    message_privacy: normalized.messagePrivacy,
    comments_privacy: normalized.commentsPrivacy,
    allow_search: normalized.allowSearch,
  };
}

export function missingUserPrivacyPatch(record = {}) {
  const patch = {};
  const normalized = userPrivacyDbPatch(record);
  Object.entries(privacyColumns).forEach(([camelKey, snakeKey]) => {
    if (record?.[camelKey] === undefined && record?.[snakeKey] === undefined) {
      patch[snakeKey] = normalized[snakeKey];
    }
  });
  return patch;
}

export function canDiscoverUser(user = {}, viewerId = null) {
  if (!user || user.is_bot) return false;
  if (String(user.id || "") === String(viewerId || "")) return false;
  const settings = normalizeUserPrivacySettings(user);
  return settings.allowSearch !== false && settings.profileVisibility !== "nobody";
}

export function isFollowing(jsonStore, followerId, followingId) {
  if (!jsonStore || !followerId || !followingId) return false;
  return !!jsonStore.get("follows", `${followerId}_${followingId}`);
}

export function privacyAllows(mode, { viewerId, ownerId, follows = false } = {}) {
  const normalized = normalizePrivacyMode(mode, "everyone");
  if (String(viewerId || "") === String(ownerId || "")) return true;
  if (normalized === "everyone") return true;
  if (normalized === "followers") return !!follows;
  return false;
}

export function canViewProfileBySettings(settings, context = {}) {
  return privacyAllows(normalizeUserPrivacySettings(settings).profileVisibility, context);
}

export function canViewStoriesBySettings(settings, context = {}) {
  return privacyAllows(normalizeUserPrivacySettings(settings).storiesVisibility, context);
}

export function canMessageBySettings(settings, context = {}) {
  return privacyAllows(normalizeUserPrivacySettings(settings).messagePrivacy, context);
}

export function canCommentBySettings(settings, context = {}) {
  return privacyAllows(normalizeUserPrivacySettings(settings).commentsPrivacy, context);
}

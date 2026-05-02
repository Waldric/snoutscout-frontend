import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
} from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  Pressable,
  Image,
  ActivityIndicator,
  TextInput,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { io, Socket } from "socket.io-client";
import { useTheme } from "../context/ThemeContext";
import { api, BASE_URL } from "../services/api";

const CHAT_READ_KEY = "snoutscout_chat_read_map";
const SOCKET_URL = BASE_URL.replace("/api", "");

export default function PetChatsScreen({ navigation, onChatEnter }: any) {
  const { colors } = useTheme();
  const [conversations, setConversations] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState<"all" | "unread">("all");
  const [readMap, setReadMap] = useState<Record<string, string>>({});
  const socketRef = useRef<Socket | null>(null);
  const currentUserIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<any[]>([]);
  const socketSetupRef = useRef(false);

  const loadConversations = useCallback(async (userId: string) => {
    setLoading(true);
    try {
      const result = await api.getConversations(userId);
      setConversations(result);
    } catch (e) {
      console.error("Failed to load conversations:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let isFocused = true;
      Promise.all([
        AsyncStorage.getItem("userId"),
        AsyncStorage.getItem(CHAT_READ_KEY),
      ]).then(([id, rawReadMap]) => {
        if (!isFocused) return;
        setCurrentUserId(id);
        currentUserIdRef.current = id;
        setReadMap(rawReadMap ? JSON.parse(rawReadMap) : {});
        if (id) {
          loadConversations(id);
        } else {
          setLoading(false);
        }
      });
      return () => {
        isFocused = false;
      };
    }, [loadConversations]),
  );

  // Keep conversations list up-to-date in real-time
  useEffect(() => {
    if (!currentUserId) return;
    if (socketSetupRef.current) return;
    socketSetupRef.current = true;

    socketRef.current?.disconnect();

    const socket = io(SOCKET_URL, { reconnection: true, reconnectionAttempts: 5 });
    socketRef.current = socket;

    socket.emit("register", currentUserId.toLowerCase());

    socket.on("connect", () => {
      console.log("[SOCKET] PetChatsScreen connected:", socket.id);
    });

    socket.on("connect_error", (err) => {
      console.error("[SOCKET] PetChatsScreen connection error:", err.message);
    });

    socket.on("receive_message", async (newMessage: any) => {
      const uid = currentUserIdRef.current;
      if (!uid) return;

      const lowerCurrent = uid.toLowerCase();
      const partnerId =
        newMessage.sender_id.toLowerCase() === lowerCurrent
          ? newMessage.receiver_id
          : newMessage.sender_id;

      // Check if conversation already exists using ref for reliable state
      const existingIdx = conversationsRef.current.findIndex(
        (c) => c.partnerId.toLowerCase() === partnerId.toLowerCase()
      );

      if (existingIdx >= 0) {
        // Update existing conversation — move to top
        setConversations((prev) => {
          const idx = prev.findIndex(
            (c) => c.partnerId.toLowerCase() === partnerId.toLowerCase()
          );
          if (idx < 0) return prev;
          const next = [...prev];
          const updated = {
            ...next[idx],
            latestMessage: newMessage.text,
            createdAt: newMessage.created_at,
          };
          next.splice(idx, 1);
          return [updated, ...next];
        });
      } else {
        // New conversation — fetch full list from server
        try {
          const updatedConversations = await api.getConversations(uid);
          setConversations(updatedConversations);
        } catch (e) {
          try {
            const partner = await api.getUserProfile(partnerId);
            setConversations((prev) => [{
              partnerId,
              partnerName: partner?.full_name || partner?.email || "Unknown User",
              partnerAvatar: partner?.avatar_url || null,
              latestMessage: newMessage.text,
              createdAt: newMessage.created_at,
              messageCount: 1,
            }, ...prev]);
          } catch {
            setConversations((prev) => [{
              partnerId,
              partnerName: "Unknown User",
              partnerAvatar: null,
              latestMessage: newMessage.text,
              createdAt: newMessage.created_at,
              messageCount: 1,
            }, ...prev]);
          }
        }
      }

      // [MESSAGING-FIX] Incoming messages should stay unread until the user opens that conversation.
      if (newMessage.sender_id.toLowerCase() !== lowerCurrent) {
        const readRaw = await AsyncStorage.getItem(CHAT_READ_KEY);
        setReadMap(readRaw ? JSON.parse(readRaw) : {});
      }
    });

    // [CONVERSATION-DELETE-FIX] Listen for conversation deletion events
    socket.on("conversation_deleted", (payload: any) => {
      const { user1, user2, deletedBy } = payload;
      const lowerDeletedBy = deletedBy?.toLowerCase();
      const lowerCurrentUserId = currentUserId?.toLowerCase();
      if (lowerDeletedBy !== lowerCurrentUserId) return;

      // Remove the deleted conversation from the list
      const lowerUser1 = user1?.toLowerCase();
      const lowerUser2 = user2?.toLowerCase();
      const partnerId = lowerUser1 === lowerCurrentUserId ? lowerUser2 : lowerUser1;
      setConversations((prev) => prev.filter((c) => c.partnerId.toLowerCase() !== partnerId));
    });

    return () => {
      socket.disconnect();
      if (socketRef.current === socket) socketRef.current = null;
      socketSetupRef.current = false;
    };
  }, [currentUserId]);

  // Keep conversationsRef in sync with state
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  const withUnreadMeta = useMemo(
    () =>
      conversations.map((item) => {
        const latestTs = item.createdAt || item.created_at;
        const readTs = readMap[item.partnerId];
        const isUnread =
          !readTs || new Date(latestTs).getTime() > new Date(readTs).getTime();
        return { ...item, isUnread };
      }),
    [conversations, readMap],
  );

  const filteredConversations = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return withUnreadMeta.filter((item) => {
      const matchesKeyword =
        !keyword ||
        (item.partnerName || "").toLowerCase().includes(keyword) ||
        (item.latestMessage || "").toLowerCase().includes(keyword);
      if (!matchesKeyword) return false;
      if (activeTab === "unread") return item.isUnread;
      return true;
    });
  }, [withUnreadMeta, search, activeTab]);

  const unreadCount = withUnreadMeta.filter((c) => c.isUnread).length;

  const markConversationRead = async (partnerId: string) => {
    const next = { ...readMap, [partnerId]: new Date().toISOString() };
    setReadMap(next);
    await AsyncStorage.setItem(CHAT_READ_KEY, JSON.stringify(next));
  };

  const formatListTime = (iso: string) => {
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay)
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={styles.headerRow}>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
          Messages
        </Text>
        <View style={{ flexDirection: "row" }}>
          <Pressable
            style={{ marginRight: 16 }}
            onPress={() => navigation.navigate("ChatNotifications")}
          >
            <Ionicons
              name="notifications-outline"
              size={26}
              color={colors.textPrimary}
            />
          </Pressable>
          <Pressable onPress={() => navigation.navigate("AddNewUsersMessages")}>
            <Ionicons
              name="add-circle-outline"
              size={26}
              color={colors.primary}
            />
          </Pressable>
        </View>
      </View>

      <View
        style={[
          styles.searchWrap,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <Ionicons
          name="search-outline"
          size={16}
          color={colors.textSecondary}
        />
        <TextInput
          style={[styles.searchInput, { color: colors.textPrimary }]}
          placeholder="Search conversations..."
          placeholderTextColor={colors.textSecondary}
          value={search}
          onChangeText={setSearch}
        />
      </View>

      <View style={styles.tabRow}>
        {[
          { key: "all", label: "All", count: withUnreadMeta.length },
          { key: "unread", label: "Unread", count: unreadCount },
        ].map((tab) => {
          const active = activeTab === tab.key;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setActiveTab(tab.key as "all" | "unread")}
              style={[
                styles.tabPill,
                {
                  backgroundColor: active
                    ? colors.primary + "20"
                    : colors.surface,
                  borderColor: active ? colors.primary : colors.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.tabText,
                  { color: active ? colors.primary : colors.textSecondary },
                ]}
              >
                {`${tab.label}${tab.key !== "all" ? ` (${tab.count})` : ""}`}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {loading ? (
        <ActivityIndicator
          size="large"
          color={colors.primary}
          style={{ marginTop: 50 }}
        />
      ) : (
        <FlatList
          data={filteredConversations}
          keyExtractor={(item) => item.partnerId}
          initialNumToRender={20}
  removeClippedSubviews={false}
          contentContainerStyle={{
            paddingBottom: 110,
            paddingHorizontal: 16,
            paddingTop: 10,
          }}
          showsVerticalScrollIndicator={false}
          ListEmptyComponent={
            <View style={{ alignItems: "center", marginTop: 40 }}>
              <Ionicons
                name="chatbubbles-outline"
                size={60}
                color={colors.border}
              />
              <Text
                style={{
                  color: colors.textSecondary,
                  marginTop: 12,
                  fontFamily: "DMSans_400Regular",
                }}
              >
                {search || activeTab !== "all"
                  ? "No conversations match your filter."
                  : "No messages yet. Tap + to start a chat!"}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              style={[
                styles.conversationCard,
                { borderBottomColor: colors.border },
              ]}
              onPress={async () => {
                await markConversationRead(item.partnerId);
                navigation.navigate("ChatScreen", {
                  receiverId: item.partnerId,
                  receiverName: item.partnerName,
                  senderId: currentUserId,
                  onChatEnter, // [MESSAGE-BADGE] pass callback
                });
              }}
            >
              <Image
                 key={item.partnerAvatar || item.partnerId}
                source={
                  item.partnerAvatar
                    ? { uri: item.partnerAvatar }
                    : require("../../assets/adaptive-icon.png")
                }
                style={styles.convoAvatar}
              />
              <View style={{ flex: 1 }}>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginBottom: 4,
                  }}
                >
                  <Text
                    style={[styles.userName, { color: colors.textPrimary }]}
                  >
                    {item.partnerName}
                  </Text>
                  <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                    {formatListTime(item.createdAt)}
                  </Text>
                </View>
                <Text
                  style={{
                    color: colors.textSecondary,
                    fontSize: 14,
                    fontFamily: "DMSans_400Regular",
                  }}
                  numberOfLines={1}
                >
                  {item.latestMessage}
                </Text>
              </View>
              {item.isUnread ? (
                <View
                  style={[
                    styles.unreadDot,
                    { backgroundColor: colors.primary },
                  ]}
                />
              ) : null}
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  headerTitle: { fontSize: 28, fontFamily: "DMSerifDisplay_400Regular" },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    marginHorizontal: 16,
    marginTop: 12,
    height: 42,
  },
  searchInput: {
    flex: 1,
    marginLeft: 8,
    fontSize: 14,
    fontFamily: "DMSans_400Regular",
  },
  tabRow: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    marginTop: 12,
  },
  tabPill: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  tabText: { fontSize: 13, fontFamily: "DMSans_700Bold" },
  conversationCard: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 16,
    borderBottomWidth: 1,
  },
  convoAvatar: {
    width: 50,
    height: 50,
    borderRadius: 25,
    marginRight: 16,
    backgroundColor: "#E9ECEF",
  },
  userName: { fontSize: 16, fontFamily: "DMSans_700Bold" },
  unreadDot: { width: 10, height: 10, borderRadius: 5, marginLeft: 8 },
});

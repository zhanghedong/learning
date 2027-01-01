import { useFocusEffect, useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing as ReanimatedEasing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import {
  feedCramCardsToSrs,
  fetchCramState,
  fetchLearningCatalog,
  fetchLearningContent,
  fetchLearningState,
  fetchPersonalCards,
  fetchRewardsHistory,
  fetchRewardsSummary,
  redeemWishGoal,
  saveLearningSettings,
  submitCardFeedback,
  submitLearningReviews,
  upsertCramHistory,
  upsertCramSession,
  upsertPersonalCard,
  type PersonalCardItem,
  type RemoteNode,
  type RemoteSubject,
  type RewardLedgerItem,
  type RewardRedemptionItem,
  type RewardSummaryResponse,
  type WeeklyDurationPoint,
} from '../api/learningApi';
import { useAuth } from '../auth/AuthProvider';
import { AboutReviewDrawer } from '../components/AboutReview';
import { AccountAvatar } from '../components/AccountAvatar';
import { AccountSheetContent } from '../components/AccountSheetContent';
import { AddTextbookDrawer } from '../components/AddTextbookDrawer';
import { BackButton } from '../components/BackButton';
import { BottomSheetDrawer } from '../components/BottomSheetDrawer';
import { FlatIcon } from '../components/FlatIcon';
import { FloatingNav, type FloatingNavItem } from '../components/FloatingNav';
import { AiTutorTab } from '../components/AiTutorTab';
import { CramModal } from '../components/CramModal';
import { TactilePressable } from '../components/TactilePressable';
import { TextbookDrawer } from '../components/TextbookDrawer';
import {
  advanceCramRound,
  gradeCramCard,
  summarizeCramSession,
  updateCramCardHistory,
  type CramCardHistory,
  type CramGradeResult,
  type CramSession,
} from '../domain/cram';
import {
  buildDailyQueue,
  previewRatingSubtitles,
  todayInTimezone,
  type CardState,
  type LearnerSettings,
  type LocalCard,
  type ReviewRating,
} from '../domain/srs';
import {
  CardDurationTracker,
  formatStudyDuration,
  getRatingLockState,
  nextRapidStreak,
} from '../domain/studyTimer';
import { poemRecallPrompt } from '../domain/poemRecall';
import { AIJIANZI_GEOMETRY_TITLE, canAccessAijianziGeometry } from '../domain/aijianziGeometry';
import { learningStore } from '../storage/database';
import type { LocalTextbookRow } from '../storage/learningDb';
import { colors, getLayoutMode, getSubjectPalette, radii, spacing } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { triggerHaptic } from '../utils/haptics';
import { speakSafe } from '../utils/tts';

const EASE_OUT = ReanimatedEasing.bezier(0.23, 1, 0.32, 1);
const APP_LOGO = require('../../assets/icon.png');
const AUTO_SPEAK_PREF_KEY = 'review_pref_auto_speak_v1';

type MainTab = 'today' | 'library' | 'tutor' | 'profile';
type StageFilter = 'all' | 'primary' | 'junior' | 'senior' | 'extra';

const STAGE_LABELS: Record<StageFilter, string> = {
  all: '全部',
  primary: '小学',
  junior: '初中',
  senior: '高中',
  extra: '课外拓展',
};

function getTimeGreeting(date = new Date()): string {
  const h = date.getHours();
  if (h >= 5 && h < 9) return '早上好，准备开始今日复习';
  if (h >= 9 && h < 12) return '上午好，准备开始今日复习';
  if (h >= 12 && h < 14) return '中午好，准备开始今日复习';
  if (h >= 14 && h < 18) return '下午好，准备开始今日复习';
  if (h >= 18 && h < 23) return '晚上好，准备开始今日复习';
  return '夜深了，复习完早点休息';
}

function formatRoundEstimate(totalCards: number, perDay: number): string {
  if (totalCards <= 0) return '暂未开启教材';
  if (perDay <= 0) return '暂不加新卡';
  const days = Math.ceil(totalCards / perDay);
  return `约 ${Math.max(1, days)} 天`;
}

function parseKeywordNotes(raw: string): {
  notes: Array<{ term: string; desc: string }>;
  translation: string;
  fallback: string;
} {
  const text = (raw || '').trim();
  if (!text) return { notes: [], translation: '', fallback: '' };
  let notesPart = text;
  let translation = '';
  const transIdx = text.indexOf('译文：');
  if (transIdx >= 0) {
    notesPart = text.slice(0, transIdx).trim();
    translation = text.slice(transIdx + 3).trim();
  }
  const notes: Array<{ term: string; desc: string }> = [];
  const regex = /【([^】]+)】([^【]+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(notesPart)) !== null) {
    const term = m[1].trim();
    const desc = m[2].trim();
    if (term && desc) notes.push({ term, desc });
  }
  const fallback = notes.length === 0 ? notesPart : '';
  return { notes, translation, fallback };
}

const STARTER_SUBJECTS: RemoteSubject[] = [
  { id: 'chinese', name: '语文字词', colorKey: 'chinese', iconName: 'book', sortOrder: 1 },
  { id: 'poem', name: '古诗文', colorKey: 'poem', iconName: 'book', sortOrder: 2 },
  { id: 'english', name: '英语单词', colorKey: 'english', iconName: 'book', sortOrder: 3 },
  { id: 'extra', name: '课外拓展', colorKey: 'extra', iconName: 'book', sortOrder: 4 },
];

const STARTER_BOOKS: LocalTextbookRow[] = [
  { id: 'demo_cn8a', subjectId: 'chinese', stage: 'junior', gradeLabel: '八年级上', publisher: '人教版', title: '人教版语文八年级上·读读写写', description: '', remoteVersion: 1, localVersion: 1, localSha256: '', cardCount: 1, updatedAt: '' },
  { id: 'demo_poem8a', subjectId: 'poem', stage: 'junior', gradeLabel: '八年级上', publisher: '人教版', title: '八上必背古诗文（含课后释词）', description: '', remoteVersion: 1, localVersion: 1, localSha256: '', cardCount: 1, updatedAt: '' },
  { id: 'demo_en8a', subjectId: 'english', stage: 'junior', gradeLabel: '八年级上', publisher: '仁爱版', title: '仁爱版英语八年级上核心词表', description: '', remoteVersion: 1, localVersion: 1, localSha256: '', cardCount: 1, updatedAt: '' },
  { id: 'demo_extra', subjectId: 'extra', stage: 'extra', gradeLabel: '课外拓展', publisher: '外研/朗文', title: '新概念英语2 · 高频短语精选', description: '', remoteVersion: 1, localVersion: 1, localSha256: '', cardCount: 1, updatedAt: '' },
];

const STARTER_NODES: RemoteNode[] = [
  { id: 'dn_1', textbookId: 'demo_cn8a', title: '第一单元 · 第1课 消息二则', sortOrder: 1 },
  { id: 'dn_2', textbookId: 'demo_poem8a', title: '第三单元 · 三峡（郦道元）', sortOrder: 1 },
  { id: 'dn_3', textbookId: 'demo_en8a', title: 'Unit 1 · Topic 1', sortOrder: 1 },
  { id: 'dn_4', textbookId: 'demo_extra', title: '分组 A（L1 - L15）', sortOrder: 1 },
];

const STARTER_CARDS: LocalCard[] = [
  {
    id: 'demo_c1', itemId: 'di_1', textbookId: 'demo_cn8a', subjectId: 'chinese', nodeId: 'dn_1', templateType: 'word', cardType: 'default', sortOrder: 1, archived: false,
    prompt: { pinyin: 'ruì bù kě dāng', hint: '想一想这个词怎么写、是什么意思', meta: '人教八上 · 第1课《消息二则》· P5' },
    answer: { hanzi: '锐不可当', meaning: '形容勇往直前的气势，不可抵挡。', example: '我军所遇之抵抗，甚为微弱。此种情况，一方面由于人民解放军英勇善战，锐不可当。' },
  },
  {
    id: 'demo_c2', itemId: 'di_2', textbookId: 'demo_poem8a', subjectId: 'poem', nodeId: 'dn_2', templateType: 'poem', cardType: 'default', sortOrder: 2, archived: false,
    prompt: { title: '三峡（节选）', author: '【北魏】郦道元', lines: ['自三峡七百里中，两岸连山，略无阙处。', '重岩叠嶂，隐天蔽日，', '自非亭午夜分，不见曦月。'], meta: '人教八上 · 《三峡》· 课后重点' },
    answer: { keywordNote: '【略无】完全没有。【阙】同“缺”，空隙、缺口。【曦】日光，这里指太阳。' },
  },
  {
    id: 'demo_c3', itemId: 'di_3', textbookId: 'demo_en8a', subjectId: 'english', nodeId: 'dn_3', templateType: 'english', cardType: 'default', sortOrder: 3, archived: false,
    prompt: { zh: '更喜欢，宁愿', meta: '仁爱八上 · Unit 1 Topic 1' },
    answer: { word: 'prefer', phonetic: '/prɪˈfɜː(r)/', pos: 'v.', example: 'I prefer rowing to cycling. (prefer doing A to doing B)' },
  },
  {
    id: 'demo_c4', itemId: 'di_4', textbookId: 'demo_extra', subjectId: 'extra', nodeId: 'dn_4', templateType: 'english', cardType: 'default', sortOrder: 4, archived: false,
    prompt: { zh: '出发，启程（短语）', meta: '课外 · 新概念英语2 · Lesson 12' },
    answer: { word: 'set out', phonetic: '/set aʊt/', pos: 'phr. v.', example: 'He will set out on a long journey across the Atlantic.' },
  },
];

type NavTab = 'today' | 'tutor' | 'profile';
const NAV_ITEMS: FloatingNavItem<NavTab>[] = [
  { key: 'today', label: '今日', icon: 'calendarDays' },
  { key: 'tutor', label: '答疑', icon: 'messageCircle' },
  { key: 'profile', label: '我的', icon: 'user' },
];

function LibrarySwipeBack({ children, onBack }: React.PropsWithChildren<{ onBack: () => void }>) {
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .hitSlop({ left: 0, width: 24 })
        .activeOffsetX(12)
        .failOffsetX(-12)
        .failOffsetY([-12, 12])
        .maxPointers(1)
        .onEnd(({ translationX, translationY, velocityX }, success) => {
          const movedRight = translationX > Math.abs(translationY);
          const swipedFarEnough = translationX >= 56;
          const flickedRight = translationX >= 24 && velocityX >= 500;
          if (success && movedRight && (swipedFarEnough || flickedRight)) {
            scheduleOnRN(onBack);
          }
        }),
    [onBack],
  );

  return (
    <GestureDetector gesture={gesture} touchAction="pan-y">
      <View collapsable={false} style={styles.libraryScreen}>{children}</View>
    </GestureDetector>
  );
}

export default function TodayScreen() {
  const router = useRouter();
  const auth = useAuth();
  const { width, height } = useWindowDimensions();
  const layout = getLayoutMode(width, height);
  const isLandscapePad = layout === 'pad-landscape';
  const isPhone = layout === 'phone';

  const [tab, setTab] = useState<MainTab>('today');
  const returnToProfile = useCallback(() => {
    setTab((current) => current === 'library' ? 'profile' : current);
  }, []);
  const [tutorKeyboardOpen, setTutorKeyboardOpen] = useState(false);
  const [tutorDrawerActive, setTutorDrawerActive] = useState(false);
  // Keep the tutor tab mounted after first visit so chat list / WebViews never reload on tab switch.
  const tutorEverOpenedRef = useRef(false);
  if (tab === 'tutor') tutorEverOpenedRef.current = true;
  const safeTopInset = useSafeAreaInsets().top;
  const tutorDrawerProgress = useSharedValue(0);
  const tutorDrawerWidth = Math.min(310, Math.round(width * 0.82));
  const tutorNavAnimStyle = useAnimatedStyle(() => {
    const p = tutorDrawerProgress.get();
    return {
      opacity: Math.max(0, 1 - p * 1.15),
      transform: [{ translateX: p * tutorDrawerWidth }],
    };
  });
  useEffect(() => {
    if (tab !== 'tutor') {
      tutorDrawerProgress.set(0);
      setTutorDrawerActive(false);
    }
  }, [tab, tutorDrawerProgress]);
  const { themeMode, theme, toggleTheme } = useTheme();
  const [addBookDrawerOpen, setAddBookDrawerOpen] = useState(false);
  const handleCloseAddBookDrawer = useCallback(() => setAddBookDrawerOpen(false), []);
  const [selectedBookId, setSelectedBookId] = useState<string>('');

  // Phase 2 state: Notebook, Rewards, Feedback modal
  const [personalCards, setPersonalCards] = useState<PersonalCardItem[]>([]);
  const [newFront, setNewFront] = useState('');
  const [newBack, setNewBack] = useState('');
  const [newNote, setNewNote] = useState('');
  const [rewardsData, setRewardsData] = useState<RewardSummaryResponse | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackNote, setFeedbackNote] = useState('');
  const [wishModalOpen, setWishModalOpen] = useState(false);
  const [draftWishTitle, setDraftWishTitle] = useState('');
  const [draftWishCost, setDraftWishCost] = useState('50');
  const [redeemingWish, setRedeemingWish] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'redemptions'>('all');
  const [ledgerItems, setLedgerItems] = useState<RewardLedgerItem[]>([]);
  const [ledgerOffset, setLedgerOffset] = useState(0);
  const [ledgerHasMore, setLedgerHasMore] = useState(false);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [redemptionItems, setRedemptionItems] = useState<RewardRedemptionItem[]>([]);
  const [redemptionOffset, setRedemptionOffset] = useState(0);
  const [redemptionHasMore, setRedemptionHasMore] = useState(false);
  const [redemptionLoading, setRedemptionLoading] = useState(false);
  const historyFetchLockRef = useRef<{ all: boolean; redemptions: boolean }>({ all: false, redemptions: false });
  const [accountDrawer, setAccountDrawer] = useState<'account' | 'tutor-login' | null>(null);
  const [todayDurationMs, setTodayDurationMs] = useState(0);
  const [weeklyDurations, setWeeklyDurations] = useState<WeeklyDurationPoint[]>([]);
  const durationTrackerRef = useRef(new CardDurationTracker());
  const answerScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const rapidStreakRef = useRef(0);
  const [ratingLocked, setRatingLocked] = useState(false);
  const [brakeHint, setBrakeHint] = useState(false);
  const ratingUnlockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(true);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    SecureStore.getItemAsync(AUTO_SPEAK_PREF_KEY)
      .then((val) => {
        if (val === '0') setAutoSpeak(false);
        else if (val === '1') setAutoSpeak(true);
      })
      .catch(() => undefined);
  }, []);

  const toggleAutoSpeak = useCallback(() => {
    setAutoSpeak((prev) => {
      const next = !prev;
      if (Platform.OS !== 'web') {
        SecureStore.setItemAsync(AUTO_SPEAK_PREF_KEY, next ? '1' : '0').catch(() => undefined);
      }
      return next;
    });
  }, []);

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncBadge, setSyncBadge] = useState<'idle' | 'syncing' | 'synced' | 'offline'>('idle');
  const [statusMsg, setStatusMsg] = useState<string>('');
  useEffect(() => {
    if (!statusMsg) return;
    const t = setTimeout(() => setStatusMsg(''), 4000);
    return () => clearTimeout(t);
  }, [statusMsg]);
  const [drawerBookId, setDrawerBookId] = useState<string | null>(null);
  const handleCloseDrawer = useCallback(() => setDrawerBookId(null), []);
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
  const [goalModalOpen, setGoalModalOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [draftDailyLimit, setDraftDailyLimit] = useState(25);
  const [draftNewLimit, setDraftNewLimit] = useState(5);
  const syncInFlightRef = useRef(false);
  const syncSeqRef = useRef(0);

  const [subjects, setSubjects] = useState<RemoteSubject[]>([]);
  const [textbooks, setTextbooks] = useState<LocalTextbookRow[]>([]);
  const [nodes, setNodes] = useState<RemoteNode[]>([]);
  const [cards, setCards] = useState<LocalCard[]>([]);
  const [states, setStates] = useState<Record<string, CardState>>({});
  const [settings, setSettings] = useState<LearnerSettings>({
    stagePreset: 'junior',
    dailyLimit: 25,
    newLimit: 5,
    timezone: 'Asia/Shanghai',
    enabledTextbooks: [],
  });
  const [pendingOutbox, setPendingOutbox] = useState(0);
  const [syncSeq, setSyncSeq] = useState(0);

  // Study session state
  const [studying, setStudying] = useState(false);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android' || tab !== 'library' || studying) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      returnToProfile();
      return true;
    });
    return () => subscription.remove();
  }, [returnToProfile, studying, tab]));
  const [sessionCards, setSessionCards] = useState<LocalCard[]>([]);
  const [sessionIndex, setSessionIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [revealedPoemAuthor, setRevealedPoemAuthor] = useState(false);
  const [revealedPoemLines, setRevealedPoemLines] = useState<Record<number, boolean>>({});
  const [isSpeakingWord, setIsSpeakingWord] = useState(false);
  const speakPulse = useSharedValue(1);
  const cardEnterX = useSharedValue(0);
  const cardEnterOpacity = useSharedValue(1);
  const cardFlipScale = useSharedValue(1);
  const answerOpacity = useSharedValue(0);
  const answerY = useSharedValue(10);
  const progressPct = useSharedValue(0);
  const speakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const speakAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: speakPulse.get() }],
  }));
  const cardEnterAnimatedStyle = useAnimatedStyle(() => ({
    opacity: cardEnterOpacity.get(),
    transform: [{ translateX: cardEnterX.get() }, { scale: cardFlipScale.get() }],
  }));
  const answerAnimatedStyle = useAnimatedStyle(() => ({
    opacity: answerOpacity.get(),
    transform: [{ translateY: answerY.get() }],
  }));
  const progressAnimatedStyle = useAnimatedStyle(() => ({
    width: `${progressPct.get()}%`,
  }));
  const [forgotCards, setForgotCards] = useState<LocalCard[]>([]);
  const [isReinforce, setIsReinforce] = useState(false);
  const [practiceLabel, setPracticeLabel] = useState('');
  const [sessionDone, setSessionDone] = useState(false);
  const [extraNewQuota, setExtraNewQuota] = useState(0);
  const [cramSessions, setCramSessions] = useState<CramSession[]>([]);
  const [cramHistory, setCramHistory] = useState<Record<string, CramCardHistory>>({});
  const [cramModalOpen, setCramModalOpen] = useState(false);
  const [activeCramSession, setActiveCramSession] = useState<CramSession | null>(null);
  const [cramRoundDone, setCramRoundDone] = useState(false);
  const [cramFedSrs, setCramFedSrs] = useState(false);
  const [cramFeedingSrs, setCramFeedingSrs] = useState(false);
  const cramTouchedRef = useRef<Set<string>>(new Set());
  const cramCardShownAtRef = useRef<number>(Date.now());

  const reloadLocal = useCallback(async () => {
    const [data, localPC, localCramSessions, localCramHist] = await Promise.all([
      learningStore.loadAllLocal(),
      learningStore.loadPersonalCardsLocal(),
      learningStore.listCramSessions(),
      learningStore.getCramCardHistoryMap(),
    ]);
    setSubjects(data.subjects);
    setTextbooks(data.textbooks);
    setNodes(data.nodes);
    setCards(data.cards);
    setStates(data.states);
    setSettings(data.settings);
    setCramSessions(localCramSessions);
    setCramHistory(localCramHist);
    setPersonalCards(localPC);
    setPendingOutbox(data.pendingOutboxCount);
    setSyncSeq(data.syncSeq);
    syncSeqRef.current = data.syncSeq;
    if (!selectedBookId && data.textbooks.length > 0) {
      setSelectedBookId(data.textbooks[0].id);
    }
  }, [selectedBookId]);

  useEffect(() => {
    reloadLocal()
      .catch(() => setStatusMsg('本地数据读取失败'))
      .finally(() => setLoading(false));
  }, [reloadLocal]);

  const handleSync = useCallback(async (silent = true) => {
    if (!auth.session || !auth.base) {
      if (!silent) setStatusMsg('请先登录账号，登录后将自动同步');
      return;
    }
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setSyncing(true);
    setSyncBadge('syncing');
    if (!silent) setStatusMsg('正在同步教材与复习进度…');
    try {
      const base = auth.base;
      const token = auth.session.token;
      const currentSeq = syncSeqRef.current;

      // 1. Flush offline review outbox first
      const outbox = await learningStore.readOutbox();
      let outcomes: Awaited<ReturnType<typeof submitLearningReviews>>['results'] = [];
      let newSeq = currentSeq;
      if (outbox.length > 0) {
        const res = await submitLearningReviews(base, token, outbox);
        outcomes = res.results;
        if (res.latestSeq > newSeq) newSeq = res.latestSeq;
      }

      // 2. Pull incremental learner state
      const remoteState = await fetchLearningState(base, token, currentSeq);
      if (remoteState.latestSeq > newSeq) newSeq = remoteState.latestSeq;
      await learningStore.applySyncOutcomes(outcomes, remoteState.states, newSeq, remoteState.settings);
      syncSeqRef.current = newSeq;
      if (typeof remoteState.todayDurationMs === 'number') {
        setTodayDurationMs(remoteState.todayDurationMs);
      }
      if (Array.isArray(remoteState.weeklyDurations)) {
        setWeeklyDurations(remoteState.weeklyDurations);
      }

      // 3. Fetch catalog and download updated textbooks whole-book atomically
      const catalog = await fetchLearningCatalog(base, token);
      await learningStore.saveCatalog(catalog.subjects, catalog.textbooks);
      const localAfter = await learningStore.loadAllLocal();
      const localMap = new Map(localAfter.textbooks.map((b) => [b.id, b]));
      let downloaded = 0;
      for (const remoteBook of catalog.textbooks) {
        const loc = localMap.get(remoteBook.id);
        if (!loc || loc.localVersion < remoteBook.publishedVersion) {
          const snap = await fetchLearningContent(base, token, remoteBook.id, remoteBook.publishedVersion);
          await learningStore.applyTextbookSnapshot(snap);
          downloaded += 1;
        }
      }

      // 4. Flush offline dirty personal cards & feedback outbox
      const dirtyPC = await learningStore.readDirtyPersonalCards();
      for (const pc of dirtyPC) {
        await upsertPersonalCard(base, token, pc);
        await learningStore.markPersonalCardSynced(pc.id);
      }
      const pendingFb = await learningStore.readFeedbackOutbox();
      for (const fb of pendingFb) {
        await submitCardFeedback(base, token, fb);
        await learningStore.deleteFeedbackOutbox(fb.id);
      }

      const dirtyCram = await learningStore.readDirtyCramSessions();
      for (const cs of dirtyCram) {
        await upsertCramSession(base, token, cs).catch(() => null);
        await learningStore.markCramSessionSynced(cs.id);
      }
      const dirtyCramHist = await learningStore.readDirtyCramHistory();
      if (dirtyCramHist.length > 0) {
        await upsertCramHistory(base, token, dirtyCramHist).catch(() => null);
        await learningStore.markCramHistorySynced(dirtyCramHist.map((h) => h.cardId));
      }

      const [pcRes, rwRes, cramRes] = await Promise.all([
        fetchPersonalCards(base, token).catch(() => null),
        fetchRewardsSummary(base, token).catch(() => null),
        fetchCramState(base, token).catch(() => null),
      ]);
      if (pcRes) await learningStore.mergeRemotePersonalCards(pcRes.cards);
      if (rwRes) setRewardsData(rwRes);
      if (cramRes) await learningStore.mergeRemoteCramState(cramRes.sessions, cramRes.cardHistory);
      await reloadLocal();
      setSyncBadge('synced');
      if (downloaded > 0) {
        setStatusMsg(`已自动同步并更新 ${downloaded} 本教材`);
      } else if (!silent) {
        setStatusMsg('已是最新内容与进度');
      }
    } catch (err) {
      setSyncBadge('offline');
      if (!silent) setStatusMsg(err instanceof Error ? err.message : '当前离线，恢复网络后自动同步');
    } finally {
      syncInFlightRef.current = false;
      setSyncing(false);
    }
  }, [auth.session, auth.base, reloadLocal]);

  // Auto-sync 1: On login / app launch, and clean reset to guest state on logout / account switch
  const prevUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!auth.ready) return;
    const nextUserId = auth.session?.user.id ?? null;
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = nextUserId;

    if (prevUserId && prevUserId !== nextUserId) {
      // Logged out or switched account: clear all in-memory user state immediately
      setRewardsData(null);
      setLedgerItems([]);
      setLedgerOffset(0);
      setLedgerHasMore(false);
      setRedemptionItems([]);
      setRedemptionOffset(0);
      setRedemptionHasMore(false);
      setTodayDurationMs(0);
      setWeeklyDurations([]);
      setPersonalCards([]);
      setCramSessions([]);
      setCramHistory({});
      setCramModalOpen(false);
      setActiveCramSession(null);
      setCramRoundDone(false);
      setExtraNewQuota(0);
      setStudying(false);
      setSessionDone(false);
      setStatusMsg('');
      void reloadLocal();
    }

    if (auth.session && auth.base) {
      void handleSync(true);
    }
  }, [auth.ready, auth.session?.token, auth.session?.user.id, auth.base, handleSync, reloadLocal]);

  // Auto-sync 2: On returning to foreground
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && auth.session && auth.base) {
        void handleSync(true);
      }
    });
    return () => sub.remove();
  }, [auth.session, auth.base, handleSync]);

  // Auto-sync 3: Periodic background sync every 60s when idle
  useEffect(() => {
    if (!auth.session || !auth.base) return;
    const timer = setInterval(() => {
      if (!studying) void handleSync(true);
    }, 60_000);
    return () => clearInterval(timer);
  }, [auth.session, auth.base, studying, handleSync]);

  // Auto-sync 4: Immediately after completing a study round
  useEffect(() => {
    if (sessionDone && auth.session && auth.base && !isStarterMode) {
      void handleSync(true);
    }
  }, [sessionDone, auth.session, auth.base, handleSync]);

  const activeSubjects = subjects.length > 0 ? subjects : STARTER_SUBJECTS;
  const activeBooks = textbooks.length > 0 ? textbooks : STARTER_BOOKS;
  const activeNodes = nodes.length > 0 ? nodes : STARTER_NODES;
  const activeCards = cards.length > 0 ? cards : STARTER_CARDS;
  const isStarterMode = textbooks.length === 0;

  const today = todayInTimezone(settings.timezone);
  const effectiveSettings = useMemo<LearnerSettings>(
    () => ({
      ...settings,
      newLimit: settings.newLimit + extraNewQuota,
      dailyLimit: settings.dailyLimit + extraNewQuota,
    }),
    [settings, extraNewQuota],
  );
  const nodeOrderMap = useMemo(
    () => new Map(activeNodes.map((n) => [n.id, n.sortOrder])),
    [activeNodes],
  );
  const disabledNodeIds = useMemo(
    () => new Set(settings.disabledNodes ?? []),
    [settings.disabledNodes],
  );
  const deferredCardIds = useMemo(
    () => new Set(settings.deferredCards ?? []),
    [settings.deferredCards],
  );

  const queueInfo = useMemo(
    () => buildDailyQueue(activeCards, states, effectiveSettings, today, nodeOrderMap),
    [activeCards, states, effectiveSettings, today, nodeOrderMap],
  );

  const enabledBookIds = useMemo(() => {
    const enabledSet = new Set(settings.enabledTextbooks);
    if (enabledSet.has('__none__')) return new Set<string>();
    return enabledSet;
  }, [settings.enabledTextbooks]);

  const enabledBooks = useMemo(
    () => activeBooks.filter((b) => enabledBookIds.has(b.id)),
    [activeBooks, enabledBookIds],
  );

  const enabledSubjects = useMemo(() => {
    const ids = new Set(enabledBooks.map((b) => b.subjectId));
    return activeSubjects.filter((s) => ids.has(s.id));
  }, [activeSubjects, enabledBooks]);

  const enabledTotalCards = useMemo(
    () =>
      activeCards.filter(
        (c) => !c.archived && enabledBookIds.has(c.textbookId) && !disabledNodeIds.has(c.nodeId) && !deferredCardIds.has(c.id),
      ).length,
    [activeCards, enabledBookIds, disabledNodeIds, deferredCardIds],
  );

  const unlearnedAvailableCount = useMemo(
    () =>
      activeCards.filter((c) => {
        const st = states[c.id];
        const isNew = !st || st.box === 0;
        return (
          isNew &&
          enabledBookIds.has(c.textbookId) &&
          !disabledNodeIds.has(c.nodeId) &&
          !deferredCardIds.has(c.id)
        );
      }).length,
    [activeCards, states, enabledBookIds, disabledNodeIds, deferredCardIds],
  );

  const subjectColorKeyMap = useMemo(
    () => new Map(activeSubjects.map((s) => [s.id, s.colorKey])),
    [activeSubjects],
  );

  const bookProgressMap = useMemo(() => {
    const map = new Map<string, { total: number; learned: number }>();
    for (const c of activeCards) {
      if (c.archived) continue;
      const entry = map.get(c.textbookId) ?? { total: 0, learned: 0 };
      entry.total += 1;
      const st = states[c.id];
      if (st && st.box > 0) entry.learned += 1;
      map.set(c.textbookId, entry);
    }
    return map;
  }, [activeCards, states]);

  const openGoalModal = () => {
    setDraftDailyLimit(settings.dailyLimit);
    setDraftNewLimit(settings.newLimit);
    setGoalModalOpen(true);
  };

  const handleSaveDailyGoal = async () => {
    const clampedDaily = Math.max(1, Math.min(200, Math.round(draftDailyLimit || 25)));
    const clampedNew = Math.max(0, Math.min(100, Math.min(clampedDaily, Math.round(draftNewLimit || 0))));
    const next: LearnerSettings = { ...settings, dailyLimit: clampedDaily, newLimit: clampedNew };
    setSettings(next);
    setGoalModalOpen(false);
    await learningStore.saveLocalSettings(next);
    if (auth.session && auth.base) {
      saveLearningSettings(auth.base, auth.session.token, next).catch(() => undefined);
    }
    setStatusMsg(`已更新每日目标：总上限 ${clampedDaily} 张，新卡 ${clampedNew} 张`);
  };

  const subjectMap = useMemo(() => new Map(activeSubjects.map((s) => [s.id, s])), [activeSubjects]);

  const startSession = (reinforce = false, customList?: LocalCard[], label = '') => {
    const list = customList ?? (reinforce ? [...forgotCards] : [...queueInfo.queue]);
    if (list.length === 0) {
      setTab('library');
      return;
    }
    setSessionCards(list);
    setSessionIndex(0);
    setFlipped(false);
    setRevealedPoemAuthor(false);
    setRevealedPoemLines({});
    setIsReinforce(reinforce);
    setPracticeLabel(label);
    setActiveCramSession(null);
    setCramRoundDone(false);
    if (!reinforce) setForgotCards([]);
    setSessionDone(false);
    setStudying(true);
  };

  const handleAddExtraNewCards = () => {
    const targetNewLimit = Math.max(settings.newLimit + extraNewQuota, queueInfo.newLearnedToday) + 5;
    const targetDailyLimit = Math.max(settings.dailyLimit + extraNewQuota, queueInfo.doneToday) + 5;
    const nextSettings: LearnerSettings = {
      ...settings,
      newLimit: targetNewLimit,
      dailyLimit: targetDailyLimit,
    };
    const nextQueue = buildDailyQueue(activeCards, states, nextSettings, today, nodeOrderMap).queue;
    const nextBonus = Math.max(
      extraNewQuota + 5,
      targetNewLimit - settings.newLimit,
      targetDailyLimit - settings.dailyLimit,
    );
    setExtraNewQuota(nextBonus);
    if (nextQueue.length > 0) {
      setStatusMsg('');
      startSession(false, nextQueue, '加学新卡');
    } else {
      setStatusMsg('当前已选教材的新卡都学完啦，可尝试自由巩固一轮');
    }
  };

  const handleFreePractice = () => {
    // Prioritize learned cards, fallback to active cards; cap at 8 cards, never changes SRS schedule
    const learned = activeCards.filter((c) => (states[c.id]?.box ?? 0) > 0);
    const pool = learned.length > 0 ? learned : activeCards;
    const picked = [...pool].sort(() => Math.random() - 0.5).slice(0, Math.min(8, pool.length));
    if (picked.length > 0) {
      startSession(true, picked, '自由巩固（不改排程）');
    }
  };

  const resolveCramQueueCards = useCallback(
    (cardIds: string[]): LocalCard[] => {
      const byId = new Map(cards.map((c) => [c.id, c]));
      return cardIds.map((id) => byId.get(id)).filter((c): c is LocalCard => Boolean(c));
    },
    [cards],
  );

  const startCramStudy = useCallback(
    (sess: CramSession) => {
      setCramModalOpen(false);
      setActiveCramSession(sess);
      setCramFedSrs(false);
      cramTouchedRef.current = new Set();
      cramCardShownAtRef.current = Date.now();
      const queueCards = resolveCramQueueCards(sess.roundQueue);
      setSessionCards(queueCards);
      setSessionIndex(0);
      setFlipped(false);
      setRevealedPoemAuthor(false);
      setRevealedPoemLines({});
      setIsReinforce(false);
      setPracticeLabel('');
      setForgotCards([]);
      setCramRoundDone(queueCards.length === 0 && sess.retryQueue.length > 0);
      setSessionDone(sess.status === 'completed' || (queueCards.length === 0 && sess.retryQueue.length === 0));
      setStudying(true);
    },
    [resolveCramQueueCards],
  );

  const exitCramStudy = useCallback(() => {
    setStudying(false);
    setActiveCramSession(null);
    setCramRoundDone(false);
    setSessionDone(false);
    void reloadLocal();
  }, [reloadLocal]);

  const handleCramRate = useCallback(
    async (result: CramGradeResult) => {
      if (!activeCramSession) return;
      const card = sessionCards[sessionIndex];
      if (!card) return;
      triggerHaptic(result === 'pass' ? 'light' : 'medium');
      const elapsed = Math.min(60_000, Math.max(0, Date.now() - cramCardShownAtRef.current));
      const nowIso = new Date().toISOString();

      const outcome = gradeCramCard(activeCramSession, card.id, result, nowIso, elapsed);
      const isFirstTouch = !cramTouchedRef.current.has(card.id);
      cramTouchedRef.current.add(card.id);
      const updatedHist = updateCramCardHistory(cramHistory[card.id], card.id, result, isFirstTouch, nowIso);

      setActiveCramSession(outcome.session);
      setCramHistory((prev) => ({ ...prev, [card.id]: updatedHist }));
      setFlipped(false);
      setRevealedPoemAuthor(false);
      setRevealedPoemLines({});
      cramCardShownAtRef.current = Date.now();

      await Promise.all([
        learningStore.saveCramSession(outcome.session, true),
        learningStore.saveCramCardHistory(updatedHist, true),
      ]);
      if (auth.session?.token) {
        const token = auth.session.token;
        upsertCramSession(auth.base, token, outcome.session)
          .then(() => learningStore.markCramSessionSynced(outcome.session.id))
          .catch(() => {});
        upsertCramHistory(auth.base, token, [updatedHist])
          .then(() => learningStore.markCramHistorySynced([updatedHist.cardId]))
          .catch(() => {});
      }

      if (outcome.completed) {
        setSessionCards([]);
        setSessionIndex(0);
        setCramRoundDone(false);
        setSessionDone(true);
        void reloadLocal();
      } else if (outcome.roundFinished) {
        setSessionCards([]);
        setSessionIndex(0);
        setCramRoundDone(true);
        void reloadLocal();
      } else {
        const nextQueueCards = resolveCramQueueCards(outcome.session.roundQueue);
        setSessionCards(nextQueueCards);
        setSessionIndex(0);
      }
    },
    [activeCramSession, sessionCards, sessionIndex, cramHistory, auth.session, auth.base, reloadLocal, resolveCramQueueCards],
  );

  const handleAdvanceCramRound = useCallback(async () => {
    if (!activeCramSession) return;
    const next = advanceCramRound(activeCramSession);
    await learningStore.saveCramSession(next, true);
    if (auth.session?.token) {
      upsertCramSession(auth.base, auth.session.token, next)
        .then(() => learningStore.markCramSessionSynced(next.id))
        .catch(() => {});
    }
    setActiveCramSession(next);
    setSessionCards(resolveCramQueueCards(next.roundQueue));
    setSessionIndex(0);
    setFlipped(false);
    setRevealedPoemAuthor(false);
    setRevealedPoemLines({});
    setCramRoundDone(false);
    cramCardShownAtRef.current = Date.now();
    void reloadLocal();
  }, [activeCramSession, auth.session, auth.base, resolveCramQueueCards, reloadLocal]);

  const handleFeedCramMissedToSrs = useCallback(
    async (missedIds: string[]) => {
      if (missedIds.length === 0 || cramFeedingSrs || cramFedSrs) return;
      setCramFeedingSrs(true);
      try {
        const dt = new Date(`${today}T00:00:00Z`);
        dt.setUTCDate(dt.getUTCDate() + 1);
        const tomorrow = dt.toISOString().slice(0, 10);
        await learningStore.applyCramFeedSrsLocal(missedIds, tomorrow);
        if (auth.session?.token) {
          await feedCramCardsToSrs(auth.base, auth.session.token, missedIds, tomorrow).catch(() => {});
        }
        setCramFedSrs(true);
        await reloadLocal();
      } finally {
        setCramFeedingSrs(false);
      }
    },
    [cramFeedingSrs, cramFedSrs, today, auth.session, auth.base, reloadLocal],
  );

  const handleRate = useCallback(async (rating: ReviewRating) => {
    const card = sessionCards[sessionIndex];
    if (!card || ratingLocked) return;
    if (ratingUnlockTimerRef.current) {
      clearTimeout(ratingUnlockTimerRef.current);
      ratingUnlockTimerRef.current = null;
    }
    setRatingLocked(false);
    setBrakeHint(false);
    const durationMs = durationTrackerRef.current.finish();
    rapidStreakRef.current = nextRapidStreak(rapidStreakRef.current, durationMs, rating);
    triggerHaptic(rating === 'forgot' ? 'medium' : 'light');
    if (!isReinforce) {
      if (card.id.startsWith('demo_')) {
        // Starter demo cards stay local in-memory so they never pollute server sync outbox
        const prev = states[card.id];
        setStates((all) => ({
          ...all,
          [card.id]: {
            cardId: card.id,
            box: rating === 'forgot' ? 1 : Math.min((prev?.box ?? 0) + 1, 5),
            dueOn: today,
            lastReviewedOn: today,
            firstLearnedOn: prev?.firstLearnedOn || today,
            lastRating: rating,
            stateVersion: (prev?.stateVersion ?? 0) + 1,
            syncSeq: 0,
            updatedAt: new Date().toISOString(),
          },
        }));
      } else {
        const { updatedState } = await learningStore.recordOfflineReview(card.id, rating, today, durationMs);
        setStates((prev) => ({ ...prev, [card.id]: updatedState }));
        setPendingOutbox((c) => c + 1);
      }
      if (durationMs > 0) {
        setTodayDurationMs((d) => d + durationMs);
        setWeeklyDurations((prev) => {
          if (prev.length === 0) return [{ date: today, durationMs, reviews: 1 }];
          const idx = prev.findIndex((p) => p.date === today);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = { ...copy[idx], durationMs: copy[idx].durationMs + durationMs, reviews: copy[idx].reviews + 1 };
            return copy;
          }
          return [...prev.slice(-6), { date: today, durationMs, reviews: 1 }];
        });
      }
      if (rating === 'forgot') {
        setForgotCards((prev) => [...prev, card]);
      }
    }
    if (sessionIndex + 1 < sessionCards.length) {
      setSessionIndex((i) => i + 1);
      setFlipped(false);
      setRevealedPoemAuthor(false);
      setRevealedPoemLines({});
    } else {
      triggerHaptic('success');
      setSessionDone(true);
    }
  }, [sessionCards, sessionIndex, isReinforce, today, states, ratingLocked]);

  // Phase 3: External keyboard shortcuts on Pad / Web (Space = flip, 1/2/3 = forgot/fuzzy/good)
  useEffect(() => {
    if (!studying || sessionDone || feedbackOpen) return;
    const g = globalThis as unknown as { addEventListener?: Function; removeEventListener?: Function };
    if (typeof g.addEventListener !== 'function' || typeof g.removeEventListener !== 'function') return;
    const onKeyDown = (e: { code?: string; key?: string; preventDefault?: () => void }) => {
      if (e.code === 'Space') {
        e.preventDefault?.();
        setFlipped(true);
      } else if (flipped) {
        if (e.key === '1') void handleRate('forgot');
        else if (e.key === '2') void handleRate('fuzzy');
        else if (e.key === '3') void handleRate('good');
      }
    };
    g.addEventListener('keydown', onKeyDown);
    return () => g.removeEventListener?.('keydown', onKeyDown);
  }, [studying, sessionDone, feedbackOpen, flipped, handleRate]);

  const persistSettingsNext = useCallback(
    async (next: LearnerSettings) => {
      setSettings(next);
      await learningStore.saveLocalSettings(next);
      if (auth.session && auth.base) {
        saveLearningSettings(auth.base, auth.session.token, next).catch(() => undefined);
      }
    },
    [auth.session, auth.base],
  );

  const toggleNodeEnabled = useCallback(
    async (nodeId: string) => {
      const cur = new Set(settings.disabledNodes ?? []);
      if (cur.has(nodeId)) cur.delete(nodeId);
      else cur.add(nodeId);
      await persistSettingsNext({ ...settings, disabledNodes: Array.from(cur) });
    },
    [settings, persistSettingsNext],
  );

  const handleDeferCurrentCard = useCallback(async () => {
    const card = sessionCards[sessionIndex];
    if (!card) return;
    durationTrackerRef.current.reset();
    setRatingLocked(false);
    setBrakeHint(false);
    if (ratingUnlockTimerRef.current) {
      clearTimeout(ratingUnlockTimerRef.current);
      ratingUnlockTimerRef.current = null;
    }
    const cur = new Set(settings.deferredCards ?? []);
    cur.add(card.id);
    await persistSettingsNext({ ...settings, deferredCards: Array.from(cur) });
    if (sessionIndex + 1 < sessionCards.length) {
      setSessionIndex((i) => i + 1);
      setFlipped(false);
      setRevealedPoemAuthor(false);
      setRevealedPoemLines({});
    } else {
      setStudying(false);
      setStatusMsg('已标为「暂未学」，后续可在教材目录中恢复');
    }
  }, [sessionCards, sessionIndex, settings, persistSettingsNext]);

  const handleRestoreDeferredCard = useCallback(
    async (cardId: string) => {
      const nextList = (settings.deferredCards ?? []).filter((id) => id !== cardId);
      await persistSettingsNext({ ...settings, deferredCards: nextList });
    },
    [settings, persistSettingsNext],
  );

  const handleRestoreAllDeferredInBook = useCallback(
    async (bookCardIds: Set<string>) => {
      const nextList = (settings.deferredCards ?? []).filter((id) => !bookCardIds.has(id));
      await persistSettingsNext({ ...settings, deferredCards: nextList });
    },
    [settings, persistSettingsNext],
  );

  const toggleTextbookEnabled = async (bookId: string) => {
    const cur = new Set<string>(settings.enabledTextbooks.filter((id) => id !== '__none__'));
    if (cur.has(bookId)) cur.delete(bookId);
    else cur.add(bookId);
    const nextEnabled = cur.size === 0 ? ['__none__'] : Array.from(cur);
    const next: LearnerSettings = { ...settings, enabledTextbooks: nextEnabled };
    setSettings(next);
    await learningStore.saveLocalSettings(next);
    if (auth.session && auth.base) {
      saveLearningSettings(auth.base, auth.session.token, next).catch(() => undefined);
    }
  };

  const handleSavePersonalCard = async () => {
    const front = newFront.trim();
    const back = newBack.trim();
    if (!front || !back) {
      setStatusMsg('请填写正面和背面内容');
      return;
    }
    const item: PersonalCardItem = { id: `pc_${Date.now()}`, front, back, note: newNote.trim(), updatedAt: new Date().toISOString() };
    await learningStore.savePersonalCardLocal(item, true);
    setPersonalCards((prev) => [item, ...prev]);
    setNewFront('');
    setNewBack('');
    setNewNote('');
    if (auth.session && auth.base) {
      upsertPersonalCard(auth.base, auth.session.token, item)
        .then(async () => {
          await learningStore.markPersonalCardSynced(item.id);
          setStatusMsg('已保存个人卡片并同步');
        })
        .catch(() => setStatusMsg('已保存在本地 SQLite，联网后自动同步'));
    } else {
      setStatusMsg('已保存在本地词本（离线可用）');
    }
  };

  const handleSubmitFeedback = async (card: LocalCard) => {
    const payload = {
      id: `fb_${Date.now()}`,
      cardId: card.id,
      textbookId: card.textbookId,
      category: '内容标疑',
      note: feedbackNote.trim() || '请家长核对课本内容',
    };
    await learningStore.queueFeedbackOffline(payload);
    setFeedbackNote('');
    setFeedbackOpen(false);
    if (auth.session && auth.base) {
      submitCardFeedback(auth.base, auth.session.token, payload)
        .then(async () => {
          await learningStore.deleteFeedbackOutbox(payload.id);
          setStatusMsg('已提交标疑反馈到家长后台');
        })
        .catch(() => setStatusMsg('已离线登记标疑反馈，联网后自动同步'));
    } else {
      setStatusMsg('已离线登记标疑反馈，登录同步后推送给家长');
    }
  };

  const openWishModal = () => {
    setDraftWishTitle(settings.wishTitle ?? '');
    setDraftWishCost(String(settings.wishCost && settings.wishCost > 0 ? settings.wishCost : 50));
    setWishModalOpen(true);
  };

  const handleSaveWishGoal = async () => {
    const cleanTitle = draftWishTitle.trim();
    if (!cleanTitle) {
      await persistSettingsNext({ ...settings, wishTitle: '', wishCost: 0 });
      setWishModalOpen(false);
      setStatusMsg('已清空心愿目标');
      return;
    }
    const parsed = parseInt(draftWishCost.replace(/[^0-9]/g, ''), 10);
    const clampedCost = Number.isNaN(parsed) ? 0 : Math.min(10000, Math.max(1, parsed));
    if (clampedCost <= 0) {
      setStatusMsg('请填写大于 0 的目标积分');
      return;
    }
    await persistSettingsNext({ ...settings, wishTitle: cleanTitle, wishCost: clampedCost });
    setWishModalOpen(false);
    setStatusMsg(`已更新心愿目标：${cleanTitle}（${clampedCost} 分）`);
  };

  const handleClearWishGoal = async () => {
    await persistSettingsNext({ ...settings, wishTitle: '', wishCost: 0 });
    setWishModalOpen(false);
    setStatusMsg('已清空心愿目标');
  };

  const loadHistoryPage = useCallback(
    async (kind: 'all' | 'redemptions', reset: boolean) => {
      if (!auth.session || !auth.base) return;
      if (historyFetchLockRef.current[kind]) return;
      const offset = reset ? 0 : kind === 'all' ? ledgerOffset : redemptionOffset;
      if (!reset && !(kind === 'all' ? ledgerHasMore : redemptionHasMore)) return;

      historyFetchLockRef.current[kind] = true;
      if (kind === 'all') setLedgerLoading(true);
      else setRedemptionLoading(true);

      try {
        if (kind === 'all') {
          const page = await fetchRewardsHistory(auth.base, auth.session.token, 'all', offset, 30);
          setLedgerItems((prev) => {
            if (reset) return page.items;
            const seen = new Set(prev.map((x) => x.id));
            return [...prev, ...page.items.filter((x) => !seen.has(x.id))];
          });
          setLedgerOffset(page.nextOffset);
          setLedgerHasMore(page.hasMore);
        } else {
          const page = await fetchRewardsHistory(auth.base, auth.session.token, 'redemptions', offset, 30);
          setRedemptionItems((prev) => {
            if (reset) return page.items;
            const seen = new Set(prev.map((x) => x.id));
            return [...prev, ...page.items.filter((x) => !seen.has(x.id))];
          });
          setRedemptionOffset(page.nextOffset);
          setRedemptionHasMore(page.hasMore);
        }
      } catch {
        // Keep existing items on network hiccup
      } finally {
        historyFetchLockRef.current[kind] = false;
        if (kind === 'all') setLedgerLoading(false);
        else setRedemptionLoading(false);
      }
    },
    [auth.session, auth.base, ledgerOffset, ledgerHasMore, redemptionOffset, redemptionHasMore],
  );

  const openHistoryModal = () => {
    setHistoryFilter('all');
    if (ledgerItems.length === 0 && rewardsData?.ledger?.length) {
      setLedgerItems(rewardsData.ledger);
    }
    if (redemptionItems.length === 0 && rewardsData?.redemptions?.length) {
      setRedemptionItems(rewardsData.redemptions);
    }
    setHistoryModalOpen(true);
    if (auth.session && auth.base) {
      void loadHistoryPage('all', true);
      void loadHistoryPage('redemptions', true);
    }
  };

  const formatLedgerTime = (iso: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  };

  const executeRedeemWish = async (title: string, cost: number) => {
    if (!auth.session || !auth.base || redeemingWish) return;
    setRedeemingWish(true);
    try {
      const res = await redeemWishGoal(auth.base, auth.session.token, { title, cost });
      await persistSettingsNext({ ...settings, wishTitle: '', wishCost: 0 });
      setStatusMsg(`已兑换「${res.rewardTitle}」（-${res.cost} 分），可以设定下一个心愿啦`);
      const fresh = await fetchRewardsSummary(auth.base, auth.session.token);
      setRewardsData(fresh);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '兑换失败');
    } finally {
      setRedeemingWish(false);
    }
  };

  const handleRedeemWish = () => {
    const title = (settings.wishTitle ?? '').trim();
    const cost = settings.wishCost ?? 0;
    const balance = rewardsData?.balance ?? 0;
    if (!auth.session || !auth.base) {
      setStatusMsg('兑换心愿需要登录并联网校验积分');
      return;
    }
    if (!title || cost <= 0) {
      openWishModal();
      return;
    }
    if (balance < cost) {
      setStatusMsg(`积分不足，还差 ${cost - balance} 分`);
      return;
    }
    if (Platform.OS === 'web') {
      void executeRedeemWish(title, cost);
      return;
    }
    Alert.alert(
      '确认兑换心愿',
      `确定使用 ${cost} 积分兑换「${title}」吗？兑换后将自动扣除对应积分并计入兑换记录。`,
      [
        { text: '再想想', style: 'cancel' },
        { text: '确认兑换', onPress: () => void executeRedeemWish(title, cost) },
      ],
    );
  };

  const triggerSpeakEnglish = useCallback((word: string, manual = false) => {
    const clean = word.trim();
    if (!clean) return;
    if (manual) {
      durationTrackerRef.current.recordInteraction();
      triggerHaptic('selection');
    }
    if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
    setIsSpeakingWord(true);
    speakPulse.set(
      withSequence(
        withTiming(1.06, { duration: 110, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
        withSpring(1, { duration: 240, dampingRatio: 0.78, reduceMotion: ReduceMotion.System }),
      ),
    );
    void speakSafe(clean, 'en');
    speakTimerRef.current = setTimeout(() => {
      setIsSpeakingWord(false);
    }, 850);
  }, [speakPulse]);

  useEffect(() => {
    return () => {
      if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
    };
  }, []);

  // UI-thread card enter transition & reset answer scroll to top when advancing cards
  useEffect(() => {
    if (!studying || sessionDone) return;
    answerScrollRef.current?.scrollTo({ y: 0, animated: false });
    cardEnterX.set(14);
    cardEnterOpacity.set(0.35);
    cardEnterX.set(withTiming(0, { duration: 160, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
    cardEnterOpacity.set(withTiming(1, { duration: 160, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
    const targetPct = sessionCards.length > 0 ? Math.round(((sessionIndex + 1) / sessionCards.length) * 100) : 0;
    progressPct.set(withTiming(targetPct, { duration: 220, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
  }, [studying, sessionDone, sessionIndex, sessionCards.length, cardEnterX, cardEnterOpacity, progressPct]);

  // UI-thread answer reveal & tactile flip micro-pulse
  useEffect(() => {
    if (!studying || sessionDone) return;
    if (flipped) {
      cardFlipScale.set(
        withSequence(
          withTiming(0.985, { duration: 90, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
          withSpring(1, { duration: 240, dampingRatio: 0.88, reduceMotion: ReduceMotion.System }),
        ),
      );
      answerOpacity.set(0);
      answerY.set(10);
      answerOpacity.set(withTiming(1, { duration: 220, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
      answerY.set(withTiming(0, { duration: 220, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
    } else {
      cardFlipScale.set(1);
      answerOpacity.set(0);
      answerY.set(10);
    }
  }, [studying, sessionDone, flipped, sessionIndex, cardFlipScale, answerOpacity, answerY]);

  // Start/reset authentic per-card duration tracker on card transitions
  useEffect(() => {
    if (!studying || sessionDone) {
      durationTrackerRef.current.reset();
      rapidStreakRef.current = 0;
      setRatingLocked(false);
      setBrakeHint(false);
      if (ratingUnlockTimerRef.current) {
        clearTimeout(ratingUnlockTimerRef.current);
        ratingUnlockTimerRef.current = null;
      }
      return;
    }
    const cur = sessionCards[sessionIndex];
    if (cur) {
      durationTrackerRef.current.start(cur.templateType);
    }
  }, [studying, sessionDone, sessionIndex, sessionCards]);

  // Pause duration tracker when app leaves foreground or feedback modal opens
  useEffect(() => {
    if (!studying || sessionDone) return;
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        durationTrackerRef.current.pause();
      } else if (!feedbackOpen) {
        durationTrackerRef.current.resume();
      }
    });
    return () => sub.remove();
  }, [studying, sessionDone, feedbackOpen]);

  useEffect(() => {
    if (!studying || sessionDone) return;
    if (feedbackOpen) {
      durationTrackerRef.current.pause();
    } else {
      durationTrackerRef.current.resume();
    }
  }, [studying, sessionDone, feedbackOpen]);

  const handleFlipCard = useCallback(() => {
    if (!flipped) {
      durationTrackerRef.current.recordInteraction();
      triggerHaptic('light');
      const cur = sessionCards[sessionIndex];
      const prevBox = cur ? (states[cur.id]?.box ?? 0) : 0;
      const { lockMs, brakeActive } = getRatingLockState(prevBox, rapidStreakRef.current);
      if (ratingUnlockTimerRef.current) {
        clearTimeout(ratingUnlockTimerRef.current);
        ratingUnlockTimerRef.current = null;
      }
      if (lockMs > 0) {
        setRatingLocked(true);
        setBrakeHint(brakeActive);
        ratingUnlockTimerRef.current = setTimeout(() => {
          setRatingLocked(false);
          setBrakeHint(false);
          ratingUnlockTimerRef.current = null;
        }, lockMs);
      } else {
        setRatingLocked(false);
        setBrakeHint(false);
      }
      setFlipped(true);
    }
  }, [flipped, sessionCards, sessionIndex, states]);

  // Auto-speak English word when flipping to reveal answer on 汉译英 cards (controlled by global autoSpeak toggle)
  useEffect(() => {
    if (!autoSpeak || !studying || sessionDone || cramRoundDone || !flipped) return;
    const card = sessionCards[sessionIndex];
    if (!card || card.templateType !== 'english') return;
    const backWord = String(card.answer.word ?? card.answer.en ?? card.prompt.word ?? card.prompt.en ?? '').trim();
    if (backWord) {
      triggerSpeakEnglish(backWord);
    }
  }, [autoSpeak, studying, sessionDone, flipped, sessionIndex, sessionCards, triggerSpeakEnglish]);

  const handleSpeakCard = async (card: LocalCard) => {
    let text = '';
    let lang: 'zh' | 'en' = 'zh';
    if (card.templateType === 'english') {
      text = String(card.answer.word ?? card.answer.en ?? card.prompt.word ?? card.prompt.en ?? '');
      lang = 'en';
    } else if (card.templateType === 'poem') {
      const lines = Array.isArray(card.prompt.lines) ? (card.prompt.lines as string[]).join('\n') : '';
      text = lines;
    } else if (card.templateType === 'word') {
      text = String(card.answer.hanzi ?? '');
    } else {
      text = String(card.prompt.question ?? '');
    }
    const res = await speakSafe(text, lang);
    if (res.warning) setStatusMsg(res.warning);
  };

  // ================= IMMERSIVE ZERO-JUMP STUDY MODE =================
  if (studying) {
    const isCramMode = Boolean(activeCramSession);
    const card = sessionCards[sessionIndex];
    const fixedCardHeight = Math.min(layout === 'pad-portrait' ? 600 : 500, Math.max(360, height - 210));

    if (isCramMode && activeCramSession && cramRoundDone) {
      return (
        <SafeAreaView style={[styles.safe, { backgroundColor: theme.bgPaper }]}>
          <View style={[styles.studyWrap, isPhone && { paddingHorizontal: 16 }]}>
            <View style={styles.studyTopBar}>
              <BackButton onPress={exitCramStudy} />
            </View>
            <View style={styles.studyCenter}>
              <View style={[styles.cardBox, { maxWidth: 540, width: '100%', alignItems: 'center', padding: isPhone ? 26 : 32, backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                <View style={[styles.doneIconCircle, { backgroundColor: theme.subjectChineseBg }]}>
                  <FlatIcon name="refresh" size={26} color={theme.subjectChinese} />
                </View>
                <Text style={[styles.doneTitle, { color: theme.textPrimary }]}>
                  第 {activeCramSession.round} 轮完成
                </Text>
                <Text style={[styles.doneSub, { color: theme.textSecondary }]}>
                  已过 {activeCramSession.masteredIds.length} 张，还有 {activeCramSession.retryQueue.length} 张待巩固。下一轮只刷这 {activeCramSession.retryQueue.length} 张，直到全部过关。
                </Text>
                <View style={{ width: '100%', gap: 12, marginTop: 24 }}>
                  <TactilePressable style={[styles.btnPrimary, { backgroundColor: theme.subjectChinese }]} onPress={() => void handleAdvanceCramRound()}>
                    <Text style={styles.btnPrimaryText}>进入第 {activeCramSession.round + 1} 轮（{activeCramSession.retryQueue.length} 张）</Text>
                  </TactilePressable>
                  <TactilePressable
                    style={[styles.btnSoft, { justifyContent: 'center', height: 48, backgroundColor: theme.bgSubtle, borderColor: theme.border }]}
                    onPress={exitCramStudy}
                  >
                    <Text style={[styles.btnSoftText, { color: theme.textPrimary }]}>先暂停，回到今日首页</Text>
                  </TactilePressable>
                </View>
              </View>
            </View>
          </View>
        </SafeAreaView>
      );
    }

    if (sessionDone && isCramMode && activeCramSession) {
      const cramSummary = summarizeCramSession(activeCramSession);
      return (
        <SafeAreaView style={[styles.safe, { backgroundColor: theme.bgPaper }]}>
          <View style={[styles.studyWrap, isPhone && { paddingHorizontal: 16 }]}>
            <View style={styles.studyTopBar}>
              <BackButton onPress={exitCramStudy} />
            </View>
            <View style={styles.studyCenter}>
              <View style={[styles.cardBox, { maxWidth: 540, width: '100%', alignItems: 'center', padding: isPhone ? 26 : 32, backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                <View style={[styles.doneIconCircle, { backgroundColor: theme.stateGoodBg }]}>
                  <FlatIcon name="check" size={26} color={theme.stateGood} />
                </View>
                <Text style={[styles.doneTitle, { color: theme.textPrimary }]}>考前速刷全部过关！</Text>
                <Text style={[styles.doneSub, { color: theme.textSecondary }]}>
                  {activeCramSession.title} · 共 {cramSummary.totalCards} 张 · 一遍通过率 {cramSummary.firstPassRate}% · 共 {cramSummary.round} 轮（{formatStudyDuration(cramSummary.durationMs)}）
                </Text>
                <View style={{ width: '100%', gap: 12, marginTop: 24 }}>
                  {cramSummary.missedCardIds.length > 0 && (
                    <TactilePressable
                      disabled={cramFedSrs || cramFeedingSrs}
                      style={[
                        styles.btnSoft,
                        {
                          justifyContent: 'center',
                          height: 48,
                          backgroundColor: cramFedSrs ? theme.bgSubtle : theme.stateFuzzyBg,
                          borderColor: cramFedSrs ? theme.border : theme.stateFuzzyBorder,
                        },
                      ]}
                      onPress={() => void handleFeedCramMissedToSrs(cramSummary.missedCardIds)}
                    >
                      <Text style={[styles.btnSoftText, { color: cramFedSrs ? theme.stateGood : theme.stateFuzzy }]}>
                        {cramFedSrs
                          ? `已将 ${cramSummary.missedCardIds.length} 张易错卡加入明日复习`
                          : `将本轮 ${cramSummary.missedCardIds.length} 张易错卡加入明日复习`}
                      </Text>
                    </TactilePressable>
                  )}
                  <TactilePressable style={[styles.btnPrimary, { backgroundColor: theme.subjectChinese }]} onPress={exitCramStudy}>
                    <Text style={styles.btnPrimaryText}>回到今日首页</Text>
                  </TactilePressable>
                </View>
              </View>
            </View>
          </View>
        </SafeAreaView>
      );
    }

    if (sessionDone) {
      return (
        <SafeAreaView style={[styles.safe, { backgroundColor: theme.bgPaper }]}>
          <View style={[styles.studyWrap, isPhone && { paddingHorizontal: 16 }]}>
            <View style={styles.studyTopBar}>
              <BackButton onPress={() => setStudying(false)} />
            </View>
            <View style={styles.studyCenter}>
              <View style={[styles.cardBox, { maxWidth: 540, width: '100%', alignItems: 'center', padding: isPhone ? 26 : 32, backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                <View style={[styles.doneIconCircle, { backgroundColor: theme.stateGoodBg }]}>
                  <FlatIcon name="check" size={26} color={theme.stateGood} />
                </View>
                <Text style={[styles.doneTitle, { color: theme.textPrimary }]}>
                  {practiceLabel ? `${practiceLabel}完成` : isReinforce ? '错卡巩固完成' : '本轮复习完成'}
                </Text>
                <Text style={[styles.doneSub, { color: theme.textSecondary }]}>
                  本轮完成 {sessionCards.length} 张卡片。
                  {isStarterMode
                    ? '登录后可自动同步全部教材与积分。'
                    : syncing
                      ? '正在后台自动同步进度…'
                      : pendingOutbox > 0
                        ? `本地已保存，联网后自动补传 ${pendingOutbox} 条。`
                        : '进度已自动同步到账号。'}
                </Text>
                <View style={{ width: '100%', gap: 12, marginTop: 24 }}>
                  {!isReinforce && forgotCards.length > 0 && (
                    <TactilePressable style={[styles.btnPrimary, { backgroundColor: theme.subjectPoem }]} onPress={() => startSession(true)}>
                      <Text style={styles.btnPrimaryText}>巩固刚才「忘了」的 {forgotCards.length} 张卡</Text>
                    </TactilePressable>
                  )}
                  <TactilePressable
                    style={[
                      !isReinforce && forgotCards.length > 0
                        ? [styles.btnSoft, { justifyContent: 'center', height: 48, backgroundColor: theme.bgSubtle, borderColor: theme.border }]
                        : [styles.btnPrimary, { backgroundColor: theme.subjectChinese }],
                    ]}
                    onPress={() => setStudying(false)}
                  >
                    <Text
                      style={
                        !isReinforce && forgotCards.length > 0
                          ? [styles.btnSoftText, { color: theme.textPrimary }]
                          : styles.btnPrimaryText
                      }
                    >
                      回到今日首页
                    </Text>
                  </TactilePressable>
                </View>
              </View>
            </View>
          </View>
        </SafeAreaView>
      );
    }

    const curState = card ? states[card.id] : undefined;
    const curBox = curState?.box ?? 0;
    const ratingSubs = previewRatingSubtitles(curBox);
    const subInfo = card ? subjectMap.get(card.subjectId) : undefined;
    const palette = getSubjectPalette(subInfo?.colorKey ?? card?.subjectId ?? 'extra', theme);
    const pct = sessionCards.length > 0 ? Math.round((sessionIndex / sessionCards.length) * 100) : 0;

    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.bgPaper }]}>
        <View style={[styles.studyWrap, isPhone && { paddingHorizontal: 16 }]}>
          {/* Top Progress Bar */}
          <View style={styles.studyTopBar}>
            <BackButton
              onPress={() => {
                if (isCramMode) {
                  exitCramStudy();
                } else {
                  setStudying(false);
                  if (auth.session && auth.base && pendingOutbox > 0) void handleSync(true);
                }
              }}
            />
            <View style={styles.progressWrap}>
              <View style={[styles.progressTrack, { backgroundColor: theme.bgSubtle }]}>
                {isCramMode && activeCramSession ? (
                  <View
                    style={[
                      styles.progressFill,
                      {
                        backgroundColor: theme.stateGood,
                        width: `${activeCramSession.totalCards > 0 ? Math.round((activeCramSession.masteredIds.length / activeCramSession.totalCards) * 100) : 0}%`,
                      },
                    ]}
                  />
                ) : (
                  <Animated.View style={[styles.progressFill, { backgroundColor: theme.stateGood }, progressAnimatedStyle]} />
                )}
              </View>
              <Text style={[styles.progressText, { color: theme.textSecondary }]}>
                {isCramMode && activeCramSession
                  ? `轮${activeCramSession.round} · ${activeCramSession.masteredIds.length}/${activeCramSession.totalCards}`
                  : `${sessionIndex + 1} / ${sessionCards.length}`}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              {card?.templateType === 'english' && (
                <TactilePressable
                  style={[
                    styles.iconBtn,
                    autoSpeak
                      ? { backgroundColor: theme.subjectChineseBg, borderColor: theme.stateGoodBorder }
                      : { backgroundColor: theme.bgSurface, borderColor: theme.border },
                  ]}
                  accessibilityLabel={autoSpeak ? '自动朗读：已开启' : '自动朗读：已关闭'}
                  onPress={toggleAutoSpeak}
                >
                  <FlatIcon
                    name={autoSpeak ? 'volume' : 'volumeOff'}
                    size={18}
                    color={autoSpeak ? theme.subjectChinese : theme.textMuted}
                  />
                </TactilePressable>
              )}
              <TactilePressable
                style={[styles.iconBtn, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}
                accessibilityLabel="标疑反馈"
                onPress={() => setFeedbackOpen(true)}
              >
                <FlatIcon name="flag" size={18} color={theme.textSecondary} />
              </TactilePressable>
            </View>
          </View>

          <Modal
            visible={feedbackOpen}
            transparent
            animationType="fade"
            onRequestClose={() => {
              Keyboard.dismiss();
              setFeedbackOpen(false);
            }}
          >
            <KeyboardAvoidingView
              style={styles.modalMask}
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            >
              <Pressable
                style={StyleSheet.absoluteFill}
                onPress={() => Keyboard.dismiss()}
              />
              <Pressable
                onPress={() => Keyboard.dismiss()}
                style={[
                  styles.cardBox,
                  {
                    width: '100%',
                    maxWidth: 440,
                    backgroundColor: theme.bgSurface,
                    borderColor: theme.border,
                    borderWidth: themeMode === 'dark' ? 1 : 0,
                  },
                ]}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <Text style={[styles.sectionTitle, { color: theme.textPrimary, marginBottom: 0 }]}>标疑 / 纠错反馈</Text>
                  <TactilePressable
                    accessibilityLabel="关闭反馈"
                    haptic="none"
                    hitSlop={8}
                    onPress={() => {
                      Keyboard.dismiss();
                      setFeedbackOpen(false);
                    }}
                  >
                    <FlatIcon name="close" size={20} color={theme.textSecondary} />
                  </TactilePressable>
                </View>
                <Text style={[styles.pageSub, { marginBottom: 12, color: theme.textSecondary }]}>提交后会推送到家长电脑后台集中核对，不影响当前复习。</Text>
                <TextInput
                  style={[
                    styles.input,
                    {
                      minHeight: 88,
                      textAlignVertical: 'top',
                      backgroundColor: theme.bgPaper,
                      borderColor: theme.borderStrong,
                      color: theme.textPrimary,
                    },
                  ]}
                  placeholder="补充说明（可选，例如：课本第 5 页注音不同）"
                  placeholderTextColor={theme.textMuted}
                  value={feedbackNote}
                  onChangeText={setFeedbackNote}
                  multiline
                  returnKeyType="done"
                  blurOnSubmit
                  onSubmitEditing={() => Keyboard.dismiss()}
                />
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                  <TactilePressable
                    style={[styles.btnSoft, { flex: 1, height: 46, backgroundColor: theme.bgSubtle, borderColor: theme.border }]}
                    onPress={() => {
                      Keyboard.dismiss();
                      setFeedbackOpen(false);
                    }}
                  >
                    <Text style={[styles.btnSoftText, { color: theme.textPrimary }]}>取消</Text>
                  </TactilePressable>
                  <TactilePressable
                    style={[styles.btnPrimary, { flex: 1, height: 46, backgroundColor: theme.subjectChinese }]}
                    onPress={() => {
                      Keyboard.dismiss();
                      if (card) void handleSubmitFeedback(card);
                    }}
                  >
                    <Text style={styles.btnPrimaryText}>提交反馈</Text>
                  </TactilePressable>
                </View>
              </Pressable>
            </KeyboardAvoidingView>
          </Modal>

          {/* Zero-Jump Fixed-Height Flashcard */}
          <View style={styles.studyCenter}>
            {card && (() => {
              const cardPad = isPhone ? 20 : 32;
              const poemLines = card.templateType === 'poem' && Array.isArray(card.prompt.lines)
                ? card.prompt.lines as string[]
                : [];
              const poemRecall = poemRecallPrompt(String(card.prompt.title ?? ''), poemLines);
              return (
              <Animated.View style={[{ width: '100%', alignItems: 'center' }, cardEnterAnimatedStyle]}>
              <View style={{ width: '100%', maxWidth: 720, height: 24, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', paddingRight: 4, marginBottom: 4 }}>
                {!isReinforce && (states[card.id]?.box ?? 0) === 0 && (
                  <Pressable
                    accessibilityLabel="标记为暂未学并跳过"
                    hitSlop={10}
                    onPress={() => void handleDeferCurrentCard()}
                    style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
                  >
                    <Text style={{ fontSize: 13, color: theme.textMuted }}>暂未学</Text>
                  </Pressable>
                )}
              </View>
              {/* Outer shadow wrapper (no overflow:hidden so iOS drop shadow renders cleanly around bottom edge) */}
              <View
                style={[
                  styles.flashcardShadow,
                  {
                    height: fixedCardHeight,
                    backgroundColor: theme.bgSurface,
                  },
                  themeMode === 'dark' && { borderWidth: 1, borderColor: theme.border, shadowOpacity: 0 },
                ]}
              >
              <View
                style={[
                  styles.flashcardInner,
                  {
                    paddingHorizontal: 0,
                    paddingTop: cardPad,
                    paddingBottom: 0,
                    backgroundColor: theme.bgSurface,
                  },
                ]}
              >
                <Pressable onPress={handleFlipCard} style={{ paddingHorizontal: cardPad }}>
                  <View style={styles.cardMetaRow}>
                    <View style={[styles.badge, { backgroundColor: palette.bg }]}>
                      <Text style={[styles.badgeText, { color: palette.fg }]}>{subInfo?.name ?? card.subjectId}</Text>
                    </View>
                    <Text style={styles.metaText} numberOfLines={1}>
                      {String(card.prompt.meta ?? '')}
                    </Text>
                  </View>

                  {/* Fixed-Height Prompt Zone (never shifts vertically on flip) */}
                  <View style={[styles.promptZone, card.templateType === 'poem' && styles.promptZoneCompact]}>
                  {card.templateType === 'word' && (
                    <>
                      <Text style={styles.promptPinyin}>{String(card.prompt.pinyin ?? '')}</Text>
                      <Text style={styles.promptHint}>
                        {flipped ? '核对汉字写法与释义' : String(card.prompt.hint ?? '想一想这个词怎么写')}
                      </Text>
                    </>
                  )}
                  {card.templateType === 'english' && (() => {
                    const frontZh = String(card.prompt.zh ?? card.answer.zh ?? card.answer.meaning ?? '').trim();
                    if (frontZh) {
                      return (
                        <Text style={[styles.promptMain, { color: theme.textPrimary }]}>{frontZh}</Text>
                      );
                    }
                    const frontEn = String(card.prompt.word ?? card.prompt.en ?? '').trim();
                    return (
                      <Pressable
                        style={{ width: '100%', flex: 1, alignItems: 'center', justifyContent: 'center' }}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          if (frontEn) triggerSpeakEnglish(frontEn, true);
                        }}
                      >
                        <Animated.View
                          style={[
                            {
                              paddingHorizontal: 14,
                              paddingVertical: 6,
                            },
                            speakAnimatedStyle,
                          ]}
                        >
                          <Text style={[styles.promptMain, { color: isSpeakingWord ? theme.subjectEnglish : theme.textPrimary }]}>
                            {frontEn}
                          </Text>
                        </Animated.View>
                      </Pressable>
                    );
                  })()}
                  {card.templateType === 'poem' && (
                    <>
                      <Text style={[styles.poemTitle, { color: theme.textPrimary }]}>
                        {flipped ? String(card.prompt.title ?? '') : poemRecall.frontTitle}
                      </Text>
                      {Boolean(card.prompt.author) && (
                        <TactilePressable
                          accessibilityRole={flipped ? undefined : 'button'}
                          accessibilityState={flipped ? undefined : { expanded: revealedPoemAuthor }}
                          disabled={flipped}
                          hitSlop={8}
                          onPress={(event) => {
                            event.stopPropagation();
                            durationTrackerRef.current.recordInteraction();
                            setRevealedPoemAuthor((visible) => !visible);
                          }}
                        >
                          <Text
                            style={[
                              styles.poemAuthorText,
                              { color: flipped || revealedPoemAuthor ? theme.textSecondary : theme.textMuted },
                            ]}
                          >
                            {flipped || revealedPoemAuthor ? String(card.prompt.author) : '点击揭晓朝代与作者'}
                          </Text>
                        </TactilePressable>
                      )}
                    </>
                  )}
                  {card.templateType === 'qa' && (
                    <>
                      <Text style={[styles.promptMain, { fontSize: 25, color: theme.textPrimary }]}>
                        {String(card.prompt.question ?? '')}
                      </Text>
                      {Boolean(card.prompt.hint) && (
                        <Text style={[styles.promptHint, { color: theme.textSecondary }]}>
                          {String(card.prompt.hint)}
                        </Text>
                      )}
                    </>
                  )}
                  </View>
                </Pressable>

                <View
                  style={[
                    styles.divider,
                    { backgroundColor: theme.border },
                    !flipped && { backgroundColor: 'transparent', borderTopWidth: 1, borderStyle: 'dashed', borderTopColor: theme.border },
                  ]}
                />

                {/* Flex-1 Edge-to-Edge Scrollable Answer Zone (scrollbar sits at outer right edge of card, content glides cleanly to rounded bottom) */}
                <ScrollView
                  ref={answerScrollRef}
                  style={styles.answerZone}
                  contentContainerStyle={[
                    styles.answerZoneInner,
                    { paddingHorizontal: cardPad, paddingTop: 16, paddingBottom: cardPad + 8 },
                  ]}
                  scrollIndicatorInsets={{ top: 6, bottom: 14, right: 2 }}
                  showsVerticalScrollIndicator
                  nestedScrollEnabled
                  onScrollBeginDrag={() => durationTrackerRef.current.recordInteraction()}
                >
                  {card.templateType === 'poem' ? (() => {
                    const lines = poemLines;
                    const maxLen = lines.reduce((m, s) => Math.max(m, s.length), 0);
                    const isProse = maxLen > 16;
                    const parsedNotes = flipped && card.answer.keywordNote
                      ? parseKeywordNotes(String(card.answer.keywordNote))
                      : null;

                    return (
                      <View style={{ width: '100%', maxWidth: 580, gap: 8 }}>
                        {lines.map((line, idx) => {
                          const visible = flipped || Boolean(revealedPoemLines[idx]);
                          const maskedLabel = idx === 0 && poemRecall.segmentHint
                            ? `${poemRecall.segmentHint} · 提示段首`
                            : `第 ${idx + 1} 句 · 点击揭晓`;
                          return (
                            <TactilePressable
                              key={idx}
                              style={[
                                styles.poemLineBox,
                                visible
                                  ? {
                                      backgroundColor: theme.bgInset,
                                      borderWidth: 0,
                                    }
                                  : {
                                      backgroundColor: theme.bgInset,
                                      borderWidth: 1,
                                      borderColor: theme.borderStrong,
                                      borderStyle: 'dashed',
                                    },
                              ]}
                              onPress={(e) => {
                                e.stopPropagation?.();
                                durationTrackerRef.current.recordInteraction();
                                const next = { ...revealedPoemLines, [idx]: !revealedPoemLines[idx] };
                                setRevealedPoemLines(next);
                                if (!flipped && next[idx] && lines.every((_, i) => Boolean(next[i]))) {
                                  handleFlipCard();
                                }
                              }}
                            >
                              {visible ? (
                                <Text
                                  style={[
                                    styles.poemLineText,
                                    {
                                      color: theme.textPrimary,
                                      textAlign: isProse ? 'left' : 'center',
                                      fontSize: isProse ? 18 : 20,
                                      lineHeight: isProse ? 28 : 28,
                                      letterSpacing: isProse ? 0.3 : 0.8,
                                    },
                                  ]}
                                >
                                  {line}
                                </Text>
                              ) : (
                                <Text style={[styles.poemLineMaskedText, { color: theme.textMuted }]}>
                                  {maskedLabel}
                                </Text>
                              )}
                            </TactilePressable>
                          );
                        })}

                        {parsedNotes && (parsedNotes.notes.length > 0 || parsedNotes.translation || parsedNotes.fallback) && (
                          <View style={[styles.poemNotesSection, { borderTopColor: theme.border }]}>
                            {parsedNotes.notes.length > 0 && (
                              <View style={{ gap: 6 }}>
                                <Text style={[styles.poemSectionLabel, { color: palette.fg }]}>重点释词</Text>
                                <View style={[styles.poemNotesCard, { backgroundColor: theme.bgInset, borderWidth: 0 }]}>
                                  {parsedNotes.notes.map((n, i) => (
                                    <Text key={i} style={[styles.poemNoteItem, { color: theme.textSecondary }]}>
                                      <Text style={{ fontWeight: '700', color: theme.textPrimary }}>【{n.term}】</Text>
                                      {n.desc}
                                    </Text>
                                  ))}
                                </View>
                              </View>
                            )}
                            {Boolean(parsedNotes.fallback) && (
                              <View style={[styles.poemNotesCard, { backgroundColor: theme.bgInset, borderWidth: 0 }]}>
                                <Text style={[styles.poemNoteItem, { color: theme.textSecondary }]}>{parsedNotes.fallback}</Text>
                              </View>
                            )}
                            {Boolean(parsedNotes.translation) && (
                              <View style={{ gap: 6, marginTop: 4 }}>
                                <Text style={[styles.poemSectionLabel, { color: theme.textSecondary }]}>白话译文</Text>
                                <View style={[styles.poemNotesCard, { backgroundColor: theme.bgInset, borderWidth: 0 }]}>
                                  <Text style={[styles.poemNoteItem, { color: theme.textSecondary }]}>{parsedNotes.translation}</Text>
                                </View>
                              </View>
                            )}
                          </View>
                        )}
                        {!flipped && (
                          <Pressable
                            onPress={handleFlipCard}
                            style={{ paddingVertical: 14, alignItems: 'center' }}
                          >
                            <Text style={{ fontSize: 13.5, color: theme.textMuted }}>
                              点击此处或标题查看全部解析与评分
                            </Text>
                          </Pressable>
                        )}
                      </View>
                    );
                  })() : !flipped ? (
                    <Pressable
                      onPress={handleFlipCard}
                      style={{ flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center', minHeight: 160 }}
                    >
                      <Text style={[styles.placeholderText, { color: theme.textMuted }]}>先在脑中回忆，点击卡片核对答案</Text>
                    </Pressable>
                  ) : card.templateType === 'word' ? (
                    <Animated.View style={[{ width: '100%', maxWidth: 560, alignItems: 'center' }, answerAnimatedStyle]}>
                      <Text style={[styles.ansHanzi, { color: theme.textPrimary }, settings.stagePreset === 'primary' && { fontSize: 64 }]}>
                        {String(card.answer.hanzi ?? '')}
                      </Text>
                      <Text style={[styles.ansMeaning, { color: theme.textPrimary }]}>{String(card.answer.meaning ?? '')}</Text>
                      {Boolean(card.answer.example) && (
                        <View style={[styles.exampleBox, { backgroundColor: theme.bgInset }]}>
                          <Text style={[styles.exampleText, { color: theme.textSecondary }]}>{String(card.answer.example)}</Text>
                        </View>
                      )}
                    </Animated.View>
                  ) : card.templateType === 'english' ? (() => {
                    const backWord = String(card.answer.word ?? card.answer.en ?? card.prompt.word ?? card.prompt.en ?? '').trim();
                    const frontZh = String(card.prompt.zh ?? card.answer.zh ?? card.answer.meaning ?? '').trim();
                    const backZh = String(card.answer.zh ?? card.answer.meaning ?? '').trim();
                    const showBackZh = Boolean(backZh) && backZh !== frontZh;
                    const speakTarget = backWord;
                    return (
                      <Pressable
                        style={{ width: '100%', flex: 1, minHeight: 180, maxWidth: 560, alignItems: 'center', justifyContent: 'flex-start' }}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          if (speakTarget) triggerSpeakEnglish(speakTarget, true);
                        }}
                      >
                        <Animated.View style={[{ width: '100%', alignItems: 'center' }, answerAnimatedStyle]}>
                        {Boolean(backWord) ? (
                          <Animated.View
                            style={[
                              {
                                paddingHorizontal: 16,
                                paddingVertical: 6,
                              },
                              speakAnimatedStyle,
                            ]}
                          >
                            <Text style={[styles.ansWord, { color: isSpeakingWord ? theme.subjectEnglish : theme.textPrimary, marginBottom: 0 }]}>
                              {backWord}
                            </Text>
                          </Animated.View>
                        ) : null}
                        {Boolean(card.answer.pos || card.answer.phonetic) && (
                          <Text style={[styles.ansPhonetic, { color: theme.textSecondary, marginTop: 6 }]}>
                            {String(card.answer.pos ?? '')} {String(card.answer.phonetic ?? '')}
                          </Text>
                        )}
                        {showBackZh && (
                          <Text style={[styles.ansMeaning, { color: theme.textPrimary, marginTop: 4 }]}>{backZh}</Text>
                        )}
                        {Boolean(card.answer.example) && (
                          <View style={[styles.exampleBox, { backgroundColor: theme.bgInset }]}>
                            <Text style={[styles.exampleText, { color: theme.textSecondary }]}>{String(card.answer.example)}</Text>
                          </View>
                        )}
                        </Animated.View>
                      </Pressable>
                    );
                  })() : (
                    <Animated.View style={[{ width: '100%', maxWidth: 560, alignItems: 'center', gap: 12 }, answerAnimatedStyle]}>
                      <Text style={[styles.qaAnswerMain, { color: theme.textPrimary }]}>
                        {String(card.answer.answer ?? '')}
                      </Text>
                      {Boolean(card.answer.detail) && (
                        <View style={[styles.poemNotesCard, { width: '100%', backgroundColor: theme.bgInset, borderWidth: 0 }]}>
                          <Text style={[styles.poemNoteItem, { color: theme.textSecondary }]}>
                            {String(card.answer.detail)}
                          </Text>
                        </View>
                      )}
                    </Animated.View>
                  )}
                </ScrollView>
              </View>
              </View>
              </Animated.View>
              );
            })()}
          </View>

          {/* Gentle rapid-tap brake notice (only shown when triggered by 3+ consecutive rapid taps) */}
          {flipped && brakeHint && ratingLocked && (
            <Text style={{ textAlign: 'center', fontSize: 13, fontWeight: '600', color: theme.stateFuzzy, marginBottom: 6 }}>
              节奏有点快哦，认真在脑中回忆一下～
            </Text>
          )}

          {/* Fixed 68px Bottom Action Bar (Zero Jump; rating buttons appear after flipping) */}
          <View style={styles.studyActions}>
            {flipped && isCramMode ? (
              <>
                <TactilePressable
                  style={[
                    styles.rateBtn,
                    {
                      backgroundColor: themeMode === 'dark' ? theme.stateForgotBg : '#FFF5F4',
                      borderColor: theme.stateForgotBorder,
                      borderBottomColor: themeMode === 'dark' ? 'rgba(224, 117, 117, 0.4)' : 'rgba(196, 77, 77, 0.34)',
                    },
                  ]}
                  onPress={() => void handleCramRate('retry')}
                >
                  <Text style={[styles.rateMain, { color: theme.stateForgot }]}>不会 · 再来</Text>
                  <Text style={[styles.rateSub, { color: theme.stateForgot, opacity: 0.8 }]}>稍后重刷</Text>
                </TactilePressable>
                <TactilePressable
                  style={[
                    styles.rateBtn,
                    {
                      backgroundColor: theme.subjectChinese,
                      borderColor: themeMode === 'dark' ? 'rgba(82, 183, 136, 0.42)' : 'rgba(24, 62, 46, 0.28)',
                      borderBottomColor: themeMode === 'dark' ? '#368A62' : '#1B4332',
                      shadowColor: '#1B4332',
                      shadowOpacity: themeMode === 'dark' ? 0.26 : 0.2,
                    },
                  ]}
                  onPress={() => void handleCramRate('pass')}
                >
                  <Text style={[styles.rateMain, { color: '#FFFFFF' }]}>会了 · 过</Text>
                  <Text style={[styles.rateSub, { color: 'rgba(255,255,255,0.85)' }]}>移出本轮</Text>
                </TactilePressable>
              </>
            ) : flipped && (
              <>
                <TactilePressable
                  disabled={ratingLocked}
                  style={[
                    styles.rateBtn,
                    {
                      backgroundColor: themeMode === 'dark' ? theme.stateForgotBg : '#FFF5F4',
                      borderColor: theme.stateForgotBorder,
                      borderBottomColor: themeMode === 'dark' ? 'rgba(224, 117, 117, 0.4)' : 'rgba(196, 77, 77, 0.34)',
                    },
                    ratingLocked && { opacity: 0.45 },
                  ]}
                  onPress={() => void handleRate('forgot')}
                >
                  <Text style={[styles.rateMain, { color: theme.stateForgot }]}>忘了</Text>
                  <Text style={[styles.rateSub, { color: theme.stateForgot, opacity: 0.8 }]}>{ratingSubs.forgot}</Text>
                </TactilePressable>
                <TactilePressable
                  disabled={ratingLocked}
                  style={[
                    styles.rateBtn,
                    {
                      backgroundColor: themeMode === 'dark' ? theme.stateFuzzyBg : '#FFF9EC',
                      borderColor: theme.stateFuzzyBorder,
                      borderBottomColor: themeMode === 'dark' ? 'rgba(226, 168, 75, 0.42)' : 'rgba(194, 130, 34, 0.36)',
                    },
                    ratingLocked && { opacity: 0.45 },
                  ]}
                  onPress={() => void handleRate('fuzzy')}
                >
                  <Text style={[styles.rateMain, { color: theme.stateFuzzy }]}>模糊</Text>
                  <Text style={[styles.rateSub, { color: theme.stateFuzzy, opacity: 0.8 }]}>{ratingSubs.fuzzy}</Text>
                </TactilePressable>
                <TactilePressable
                  disabled={ratingLocked}
                  style={[
                    styles.rateBtn,
                    {
                      backgroundColor: theme.subjectChinese,
                      borderColor: themeMode === 'dark' ? 'rgba(82, 183, 136, 0.42)' : 'rgba(24, 62, 46, 0.28)',
                      borderBottomColor: themeMode === 'dark' ? '#368A62' : '#1B4332',
                      shadowColor: '#1B4332',
                      shadowOpacity: themeMode === 'dark' ? 0.26 : 0.2,
                    },
                    ratingLocked && { opacity: 0.45 },
                  ]}
                  onPress={() => void handleRate('good')}
                >
                  <Text style={[styles.rateMain, { color: '#FFFFFF' }]}>记得</Text>
                  <Text style={[styles.rateSub, { color: 'rgba(255,255,255,0.85)' }]}>{ratingSubs.good}</Text>
                </TactilePressable>
              </>
            )}
          </View>
        </View>
      </SafeAreaView>
    );
  }

  // ================= MAIN SHELL (FLOATING PILL NAV) =================
  const drawerBook = drawerBookId ? activeBooks.find((b) => b.id === drawerBookId) ?? null : null;
  const drawerBookNodes = drawerBook ? activeNodes.filter((n) => n.textbookId === drawerBook.id) : [];

  const handleTabSelect = (nextTab: MainTab) => {
    if (nextTab === tab) return;
    setTab(nextTab);
    if (nextTab === 'profile' && auth.session && auth.base) {
      fetchRewardsSummary(auth.base, auth.session.token).then(setRewardsData).catch(() => undefined);
    }
  };

  const UtilityBar = (
    <View style={[styles.utilityRow, isPhone && { marginBottom: 16 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 }}>
        <Image source={APP_LOGO} style={styles.brandLogo} />
        <Text style={{ fontSize: 18, fontWeight: '700', color: theme.textPrimary, letterSpacing: -0.3 }}>竹简</Text>
      </View>
    </View>
  );

  return (
    <SafeAreaView
      edges={tab === 'tutor' ? ['left', 'right'] : ['top', 'left', 'right']}
      style={[styles.safe, { backgroundColor: theme.bgPaper }]}
    >
      <View style={[styles.shell, !isLandscapePad && { flexDirection: 'column' }]}>
        {isLandscapePad && (
          <FloatingNav
            items={NAV_ITEMS}
            activeKey={tab === 'library' ? 'profile' : tab}
            onSelect={handleTabSelect}
            orientation="vertical"
            theme={theme}
          />
        )}

        <View style={{ flex: 1, zIndex: tab === 'tutor' && isLandscapePad && tutorDrawerActive ? 100 : undefined }}>
          {tutorEverOpenedRef.current ? (
            <View
              pointerEvents={tab === 'tutor' ? 'auto' : 'none'}
              style={[
                StyleSheet.absoluteFill,
                // While hidden the SafeAreaView adds a top inset; extend upward so the layout
                // stays identical to the full-bleed tutor layout (no relayout on switch).
                tab !== 'tutor' && { top: -safeTopInset, opacity: 0 },
              ]}
            >
              <AiTutorTab
                active={tab === 'tutor'}
                theme={theme}
                isPhone={isPhone}
                isLandscapePad={isLandscapePad}
                onOpenLogin={() => setAccountDrawer('tutor-login')}
                onKeyboardVisibilityChange={setTutorKeyboardOpen}
                onDrawerActiveChange={setTutorDrawerActive}
                drawerProgress={tutorDrawerProgress}
              />
            </View>
          ) : null}
          {tab === 'tutor' ? null : tab === 'library' ? (
            <LibrarySwipeBack onBack={returnToProfile}>
              {/* Fixed top bar: Back to Profile + '+ 添加教材' */}
              <View
                style={{
                  width: '100%',
                  maxWidth: 1080,
                  alignSelf: 'center',
                  paddingHorizontal: isPhone ? 16 : 28,
                  paddingTop: isPhone ? 10 : 18,
                  paddingBottom: 8,
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  backgroundColor: theme.bgPaper,
                }}
              >
                <TactilePressable
                  accessibilityLabel="返回我的"
                  onPress={returnToProfile}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    height: 36,
                    paddingHorizontal: 10,
                    borderRadius: radii.pill,
                  }}
                >
                  <FlatIcon name="back" size={18} color={theme.textPrimary} />
                  <Text style={{ fontSize: 15, fontWeight: '600', color: theme.textPrimary }}>教材管理</Text>
                </TactilePressable>
                <TactilePressable
                  accessibilityLabel="添加教材"
                  onPress={() => setAddBookDrawerOpen(true)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                    height: 36,
                    paddingHorizontal: 14,
                    borderRadius: radii.pill,
                    backgroundColor: theme.subjectChineseBg,
                  }}
                >
                  <FlatIcon name="plus" size={16} color={theme.subjectChinese} strokeWidth={2.4} />
                  <Text style={{ fontSize: 14, fontWeight: '700', color: theme.subjectChinese }}>添加教材</Text>
                </TactilePressable>
              </View>

              {loading ? (
                <ActivityIndicator size="large" color={theme.subjectChinese} style={{ marginTop: 60 }} />
              ) : enabledBooks.length === 0 ? (
                <View
                  style={{
                    flex: 1,
                    alignItems: 'center',
                    justifyContent: 'center',
                    paddingHorizontal: 32,
                    paddingBottom: isLandscapePad ? 40 : 120,
                    gap: 14,
                  }}
                >
                  <View
                    style={{
                      width: 64,
                      height: 64,
                      borderRadius: 32,
                      backgroundColor: theme.subjectChineseBg,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <FlatIcon name="book" size={28} color={theme.subjectChinese} strokeWidth={1.8} />
                  </View>
                  <Text style={{ fontSize: 18, fontWeight: '700', color: theme.textPrimary }}>还没有添加教材</Text>
                  <Text style={{ fontSize: 14.5, color: theme.textSecondary, textAlign: 'center', lineHeight: 22 }}>
                    点击下方按钮，从教材库中勾选你要学习的教材
                  </Text>
                  <TactilePressable
                    onPress={() => setAddBookDrawerOpen(true)}
                    style={[
                      styles.heroActionBtn,
                      {
                        marginTop: 6,
                        paddingHorizontal: 28,
                        backgroundColor: theme.subjectChinese,
                        borderWidth: 0,
                        flexDirection: 'row',
                        gap: 8,
                      },
                    ]}
                  >
                    <FlatIcon name="plus" size={18} color="#FFFFFF" strokeWidth={2.4} />
                    <Text style={[styles.heroActionText, { color: '#FFFFFF' }]}>添加教材</Text>
                  </TactilePressable>
                </View>
              ) : (
                <ScrollView
                  style={styles.main}
                  contentContainerStyle={[
                    styles.mainInner,
                    isPhone && { paddingHorizontal: 16, paddingTop: 6 },
                    !isPhone && { paddingTop: 8 },
                    !isLandscapePad && { paddingBottom: isPhone ? 116 : 132 },
                  ]}
                >
                  <View style={styles.scopeGrid}>
                    {enabledBooks.map((b) => {
                      const pal = getSubjectPalette(subjectMap.get(b.subjectId)?.colorKey ?? b.subjectId, theme);
                      const prog = bookProgressMap.get(b.id) ?? { total: b.cardCount, learned: 0 };
                      const totalCount = prog.total || b.cardCount;
                      const learnedCount = Math.min(prog.learned, totalCount);
                      const pct = totalCount > 0 ? Math.round((learnedCount / totalCount) * 100) : 0;
                      const isCompleted = totalCount > 0 && learnedCount >= totalCount;
                      return (
                        <TactilePressable
                          key={b.id}
                          style={[
                            styles.bookCard,
                            {
                              backgroundColor: theme.bgSurface,
                              borderColor: theme.border,
                              width: isPhone ? '100%' : '48.5%',
                            },
                          ]}
                          onPress={() => {
                            setSelectedBookId(b.id);
                            setExpandedCardId(null);
                            setDrawerBookId(b.id);
                          }}
                        >
                          <View style={styles.bookRow}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, flexWrap: 'wrap' }}>
                              <View style={[styles.badge, { backgroundColor: pal.bg }]}>
                                <Text style={[styles.badgeText, { color: pal.fg }]}>
                                  {STAGE_LABELS[b.stage]} · {b.gradeLabel || '通用'}
                                </Text>
                              </View>
                              {isCompleted && (
                                <View style={[styles.badge, { backgroundColor: theme.stateGoodBg, flexDirection: 'row', alignItems: 'center', gap: 4 }]}>
                                  <FlatIcon name="checkCircle" size={13} color={theme.stateGood} strokeWidth={2.2} />
                                  <Text style={[styles.badgeText, { color: theme.stateGood }]}>已学完</Text>
                                </View>
                              )}
                            </View>
                          </View>

                          <Text style={[styles.bookTitle, { color: theme.textPrimary, fontSize: 16 }]}>{b.title}</Text>

                          {/* Textbook Learning Progress */}
                          <View style={{ gap: 6, marginTop: 2 }}>
                            <View style={{ height: 5, borderRadius: 3, backgroundColor: theme.bgSubtle, overflow: 'hidden' }}>
                              <View
                                style={{
                                  height: '100%',
                                  width: `${pct}%`,
                                  borderRadius: 3,
                                  backgroundColor: isCompleted ? theme.stateGood : pal.fg,
                                }}
                              />
                            </View>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                              <Text style={[styles.bookMeta, { color: isCompleted ? theme.stateGood : theme.textSecondary, fontVariant: ['tabular-nums'], fontWeight: isCompleted ? '600' : '400' }]}>
                                已学 {learnedCount} / {totalCount} 张 · {pct}%
                              </Text>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.textSecondary }}>查看目录</Text>
                                <FlatIcon name="chevronRight" size={14} color={theme.textMuted} />
                              </View>
                            </View>
                          </View>
                        </TactilePressable>
                      );
                    })}
                  </View>
                </ScrollView>
              )}
            </LibrarySwipeBack>
          ) : (
            <ScrollView
              style={styles.main}
              contentContainerStyle={[
                styles.mainInner,
                isPhone && { paddingHorizontal: 16, paddingTop: 10 },
                !isLandscapePad && { paddingBottom: isPhone ? 116 : 132 },
              ]}
            >
          {tab === 'today' && UtilityBar}

          {Boolean(statusMsg) && (
            <View style={[styles.statusBanner, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
              <Text style={[styles.statusBannerText, { color: theme.textSecondary }]}>{statusMsg}</Text>
            </View>
          )}

          <View>
          {loading ? (
            <ActivityIndicator size="large" color={theme.subjectChinese} style={{ marginTop: 60 }} />
          ) : tab === 'today' ? (() => {
            const todayTotalPlan = queueInfo.doneToday + queueInfo.queue.length;
            const todayProgressPct = todayTotalPlan > 0 ? Math.min(100, Math.round((queueInfo.doneToday / todayTotalPlan) * 100)) : 100;
            const doneDays = rewardsData?.weekDaysDone ?? (queueInfo.doneToday > 0 ? 1 : 0);
            return (
            <View style={{ gap: isPhone ? 16 : 22 }}>
              {isStarterMode && (
                <TactilePressable
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' }}
                  onPress={() => setAccountDrawer('account')}
                >
                  <Text style={{ fontSize: 13.5, color: theme.accentGold, fontWeight: '600' }}>
                    当前为演示模式 · 登录同步全部教材 →
                  </Text>
                </TactilePressable>
              )}

              {/* Two-column Pad Dashboard (Hero + Weekly Streak) */}
              <View style={[styles.dashboardGrid, !isLandscapePad && { flexDirection: 'column', gap: isPhone ? 16 : 20 }]}>
                <View style={[styles.cardBox, isPhone && { padding: 22 }, { flex: 1.4, backgroundColor: theme.bgSurface, justifyContent: 'space-between' }]}>
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={{ fontSize: 16, fontWeight: '700', color: theme.textPrimary }}>今日复习</Text>
                      <Text style={{ fontSize: 13.5, fontWeight: '600', color: theme.textSecondary, fontVariant: ['tabular-nums'] }}>
                        {queueInfo.doneToday} / {todayTotalPlan} 张{todayDurationMs > 0 ? ` · 已专注 ${formatStudyDuration(todayDurationMs)}` : ''}
                      </Text>
                    </View>
                    <View style={[styles.progressTrack, { height: 6, backgroundColor: theme.bgSubtle }]}>
                      <View style={[styles.progressFill, { width: `${todayProgressPct}%`, backgroundColor: theme.subjectChinese }]} />
                    </View>
                  </View>

                  <View
                    style={[
                      styles.metricsRow,
                      {
                        marginVertical: isPhone ? 20 : 24,
                        gap: 0,
                        flexWrap: 'nowrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      },
                    ]}
                  >
                    <View style={{ flex: 1, alignItems: 'center' }}>
                      <Text style={[styles.metricNum, isPhone && { fontSize: 32 }, { color: theme.textPrimary, fontVariant: ['tabular-nums'] }]}>
                        {queueInfo.queue.length}
                      </Text>
                      <Text style={[styles.metricLbl, isPhone && { fontSize: 13 }, { color: theme.textSecondary }]}>待复习</Text>
                    </View>
                    <View style={{ width: 1, height: 34, backgroundColor: theme.border }} />
                    <View style={{ flex: 1, alignItems: 'center' }}>
                      <Text style={[styles.metricNum, isPhone && { fontSize: 32 }, { color: theme.stateGood, fontVariant: ['tabular-nums'] }]}>
                        {queueInfo.doneToday}
                      </Text>
                      <Text style={[styles.metricLbl, isPhone && { fontSize: 13 }, { color: theme.textSecondary }]}>已完成</Text>
                    </View>
                    <View style={{ width: 1, height: 34, backgroundColor: theme.border }} />
                    <View style={{ flex: 1, alignItems: 'center' }}>
                      <Text style={[styles.metricNum, isPhone && { fontSize: 32 }, { color: theme.accentGold, fontVariant: ['tabular-nums'] }]}>
                        +{queueInfo.doneToday}
                      </Text>
                      <Text style={[styles.metricLbl, isPhone && { fontSize: 13 }, { color: theme.textSecondary }]}>积分</Text>
                    </View>
                  </View>

                  {queueInfo.queue.length > 0 ? (
                    <TactilePressable
                      haptic="light"
                      style={[
                        styles.heroActionBtn,
                        {
                          width: '100%',
                          backgroundColor: theme.subjectChinese,
                          borderWidth: 0,
                        },
                      ]}
                      onPress={() => startSession(false)}
                    >
                      <FlatIcon name="play" size={16} color="#FFFFFF" />
                      <Text style={[styles.heroActionText, { color: '#FFFFFF' }]}>开始今日复习</Text>
                    </TactilePressable>
                  ) : activeCards.length === 0 ? (
                    <TactilePressable
                      haptic="light"
                      style={[
                        styles.heroActionBtn,
                        { width: '100%', backgroundColor: theme.subjectChinese, borderWidth: 0 },
                      ]}
                      onPress={() => setTab('library')}
                    >
                      <Text style={[styles.heroActionText, { color: '#FFFFFF' }]}>去选择教材</Text>
                    </TactilePressable>
                  ) : (
                    <View style={{ gap: 12 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 4 }}>
                        <FlatIcon name="checkCircle" size={18} color={theme.stateGood} />
                        <Text style={{ fontSize: 15, fontWeight: '600', color: theme.stateGood }}>今日目标已达成</Text>
                      </View>
                      <View style={{ flexDirection: 'row', gap: 10 }}>
                        {unlearnedAvailableCount > 0 && (
                          <TactilePressable
                            haptic="light"
                            style={[
                              styles.heroActionBtn,
                              { flex: 1, minWidth: 0, paddingHorizontal: 14, backgroundColor: theme.subjectChinese, borderWidth: 0 },
                            ]}
                            onPress={handleAddExtraNewCards}
                          >
                            <Text style={[styles.heroActionText, isPhone && { fontSize: 15.5 }, { color: '#FFFFFF' }]}>加学 5 张新卡</Text>
                          </TactilePressable>
                        )}
                        <TactilePressable
                          haptic="light"
                          style={[
                            styles.heroActionBtn,
                            { flex: 1, minWidth: 0, paddingHorizontal: 14, backgroundColor: theme.bgSubtle, borderWidth: 0 },
                          ]}
                          onPress={handleFreePractice}
                        >
                          <Text style={[styles.heroActionText, isPhone && { fontSize: 15.5 }, { color: theme.textPrimary }]}>自由巩固一轮</Text>
                        </TactilePressable>
                      </View>
                    </View>
                  )}
                </View>

                {/* Exam Cram Card — compact secondary card directly below Today Review */}
                {(() => {
                  const latestActiveCram = cramSessions.find((s) => s.status === 'active') ?? null;
                  const activeLeft = latestActiveCram
                    ? latestActiveCram.roundQueue.length + latestActiveCram.retryQueue.length
                    : 0;
                  const cramPct = latestActiveCram && latestActiveCram.totalCards > 0
                    ? Math.round((latestActiveCram.masteredIds.length / latestActiveCram.totalCards) * 100)
                    : 0;
                  return (
                    <View
                      style={[
                        styles.cardBox,
                        isPhone && { paddingHorizontal: 20, paddingVertical: 16 },
                        {
                          backgroundColor: theme.bgSurface,
                          gap: 12,
                        },
                      ]}
                    >
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontSize: 16, fontWeight: '700', color: theme.textPrimary }}>考前速刷</Text>
                        {latestActiveCram && (
                          <TactilePressable
                            haptic="light"
                            hitSlop={8}
                            onPress={() => setCramModalOpen(true)}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}
                          >
                            <Text style={{ fontSize: 13.5, fontWeight: '500', color: theme.textSecondary }}>选单元</Text>
                            <FlatIcon name="chevronRight" size={14} color={theme.textMuted} />
                          </TactilePressable>
                        )}
                      </View>

                      {latestActiveCram ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                          <View style={{ flex: 1, gap: 6 }}>
                            <Text style={{ fontSize: 14.5, fontWeight: '600', color: theme.textPrimary }} numberOfLines={1}>
                              {latestActiveCram.title}
                            </Text>
                            <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.bgSubtle, overflow: 'hidden' }}>
                              <View
                                style={{
                                  height: '100%',
                                  width: `${cramPct}%`,
                                  borderRadius: 2,
                                  backgroundColor: theme.subjectChinese,
                                }}
                              />
                            </View>
                            <Text style={{ fontSize: 12.5, color: theme.textMuted, fontVariant: ['tabular-nums'] }}>
                              第 {latestActiveCram.round} 轮 · 已过 {latestActiveCram.masteredIds.length}/{latestActiveCram.totalCards} · 剩 {activeLeft} 张
                            </Text>
                          </View>
                          <TactilePressable
                            haptic="light"
                            onPress={() => startCramStudy(latestActiveCram)}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 5,
                              paddingHorizontal: 16,
                              height: 38,
                              borderRadius: 999,
                              backgroundColor: theme.subjectChineseBg,
                            }}
                          >
                            <FlatIcon name="play" size={13} color={theme.subjectChinese} />
                            <Text style={{ fontSize: 14, fontWeight: '700', color: theme.subjectChinese }}>开始</Text>
                          </TactilePressable>
                        </View>
                      ) : (
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                          <Text style={{ flex: 1, fontSize: 13.5, color: theme.textSecondary, lineHeight: 19 }}>
                            按单元快速过一遍，会的一遍过，不会的反复练
                          </Text>
                          <TactilePressable
                            haptic="light"
                            onPress={() => setCramModalOpen(true)}
                            style={{
                              paddingHorizontal: 16,
                              height: 36,
                              borderRadius: 999,
                              alignItems: 'center',
                              justifyContent: 'center',
                              backgroundColor: theme.subjectChinese,
                            }}
                          >
                            <Text style={{ fontSize: 13.5, fontWeight: '700', color: '#FFFFFF' }}>选单元</Text>
                          </TactilePressable>
                        </View>
                      )}
                    </View>
                  );
                })()}

                <View style={[styles.cardBox, isPhone && { padding: 22 }, { flex: 1, backgroundColor: theme.bgSurface, justifyContent: 'space-between' }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 16, fontWeight: '700', color: theme.textPrimary }}>本周坚持</Text>
                    <Text style={{ fontSize: 13.5, fontWeight: '600', color: theme.accentGold, fontVariant: ['tabular-nums'] }}>
                      {doneDays} / 5 天 · 达标 +20 分
                    </Text>
                  </View>
                  <View style={[styles.streakRow, { marginTop: 18, marginBottom: 2 }]}>
                    {['一', '二', '三', '四', '五', '六', '日'].map((d, idx) => {
                      const isDone = idx < doneDays;
                      return (
                        <View key={d} style={{ alignItems: 'center', gap: 7 }}>
                          <View
                            style={[
                              styles.streakDot,
                              {
                                backgroundColor: isDone ? theme.subjectChinese : theme.bgSubtle,
                                borderWidth: 0,
                              },
                            ]}
                          >
                            {isDone ? <FlatIcon name="check" size={16} color="#FFFFFF" /> : null}
                          </View>
                          <Text style={{ fontSize: 12.5, fontWeight: isDone ? '600' : '400', color: isDone ? theme.textPrimary : theme.textMuted }}>
                            周{d}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>
              </View>

              {/* Weekly Focus Bar Chart + Next Wish Reward Card */}
              <View style={[styles.dashboardGrid, !isLandscapePad && { flexDirection: 'column', gap: isPhone ? 16 : 20 }]}>
                {/* Card 1: 7-Day Focus Duration Bar Chart */}
                {(() => {
                  const weekdayShort = ['日', '一', '二', '三', '四', '五', '六'];
                  const chartDays: WeeklyDurationPoint[] =
                    weeklyDurations.length === 7
                      ? weeklyDurations
                      : Array.from({ length: 7 }, (_, i) => {
                          const d = new Date();
                          d.setDate(d.getDate() - (6 - i));
                          const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                          const found = weeklyDurations.find((p) => p.date === iso);
                          return found ?? { date: iso, durationMs: iso === today ? todayDurationMs : 0, reviews: 0 };
                        });
                  const totalWeekMs = chartDays.reduce((s, p) => s + p.durationMs, 0);
                  const maxMs = Math.max(60_000, ...chartDays.map((p) => p.durationMs));
                  return (
                    <View style={[styles.cardBox, isPhone && { padding: 20 }, { flex: 1.15, backgroundColor: theme.bgSurface, gap: 14 }]}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontSize: 16, fontWeight: '700', color: theme.textPrimary }}>本周专注</Text>
                        <Text style={{ fontSize: 13.5, fontWeight: '600', color: totalWeekMs > 0 ? theme.subjectChinese : theme.textMuted, fontVariant: ['tabular-nums'] }}>
                          {totalWeekMs > 0 ? `共 ${formatStudyDuration(totalWeekMs)}` : '开始记录'}
                        </Text>
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', height: 96, paddingTop: 18, gap: 8 }}>
                        {chartDays.map((pt, idx) => {
                          const isToday = pt.date === today || idx === chartDays.length - 1;
                          const dt = new Date(`${pt.date}T00:00:00`);
                          const dayLbl = isToday ? '今' : weekdayShort[Number.isNaN(dt.getDay()) ? 0 : dt.getDay()];
                          const barH = pt.durationMs > 0 ? Math.max(10, Math.round((pt.durationMs / maxMs) * 56)) : 5;
                          const tinyVal =
                            pt.durationMs >= 60_000
                              ? `${Math.round(pt.durationMs / 60_000)}m`
                              : pt.durationMs > 0
                                ? `${Math.max(1, Math.round(pt.durationMs / 1000))}s`
                                : '';
                          return (
                            <View key={pt.date} style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 5 }}>
                              <Text style={{ fontSize: 10.5, color: isToday ? theme.subjectChinese : theme.textMuted, fontWeight: isToday ? '700' : '500', fontVariant: ['tabular-nums'], height: 14 }}>
                                {tinyVal}
                              </Text>
                              <View
                                style={{
                                  width: isPhone ? 18 : 22,
                                  height: barH,
                                  borderRadius: 6,
                                  backgroundColor:
                                    pt.durationMs === 0
                                      ? theme.bgSubtle
                                      : isToday
                                        ? theme.subjectChinese
                                        : theme.stateGood,
                                  opacity: pt.durationMs === 0 ? 1 : isToday ? 1 : 0.42,
                                }}
                              />
                              <Text style={{ fontSize: 12, fontWeight: isToday ? '700' : '500', color: isToday ? theme.textPrimary : theme.textMuted }}>
                                {dayLbl}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    </View>
                  );
                })()}

                {/* Card 2: Next Wish Reward Progress */}
                {(() => {
                  const balance = rewardsData?.balance ?? queueInfo.doneToday;
                  const wishTitle = (settings.wishTitle ?? '').trim();
                  const wishCost = settings.wishCost ?? 0;
                  const hasWish = Boolean(wishTitle && wishCost > 0);
                  const canRedeem = hasWish && balance >= wishCost;
                  const pct = hasWish ? Math.min(100, Math.round((balance / wishCost) * 100)) : 0;
                  const remaining = hasWish ? Math.max(0, wishCost - balance) : 0;
                  return (
                    <TactilePressable
                      haptic="none"
                      onPress={() => (hasWish ? handleTabSelect('profile') : openWishModal())}
                      style={[styles.cardBox, isPhone && { padding: 20 }, { flex: 1, backgroundColor: theme.bgSurface, justifyContent: 'space-between', gap: 14 }]}
                    >
                      {!isPhone && (
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Text style={{ fontSize: 16, fontWeight: '700', color: theme.textPrimary }}>下一个心愿</Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                            <Text style={{ fontSize: 13, fontWeight: '600', color: canRedeem ? theme.stateGood : theme.accentGold }}>
                              {canRedeem ? '已可兑换' : hasWish ? '去看看' : '去设定'}
                            </Text>
                            <FlatIcon name="chevronRight" size={15} color={canRedeem ? theme.stateGood : theme.accentGold} />
                          </View>
                        </View>
                      )}

                      {hasWish ? (
                        <View style={{ gap: 10 }}>
                          <Text numberOfLines={1} style={{ fontSize: 17, fontWeight: '700', color: theme.textPrimary }}>
                            {wishTitle}
                          </Text>
                          <View style={{ height: 7, borderRadius: 4, backgroundColor: theme.bgSubtle, overflow: 'hidden' }}>
                            <View
                              style={{
                                height: '100%',
                                width: `${pct}%`,
                                borderRadius: 4,
                                backgroundColor: canRedeem ? theme.stateGood : theme.accentGold,
                              }}
                            />
                          </View>
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text style={{ fontSize: 13, fontWeight: '600', color: canRedeem ? theme.stateGood : theme.textSecondary }}>
                              {canRedeem ? '积分已攒够，点此去兑换' : `还差 ${remaining} 分就能兑换`}
                            </Text>
                            <Text style={{ fontSize: 13, fontWeight: '700', color: canRedeem ? theme.stateGood : theme.accentGold, fontVariant: ['tabular-nums'] }}>
                              {balance} / {wishCost}
                            </Text>
                          </View>
                        </View>
                      ) : (
                        <View style={{ gap: 6 }}>
                          <Text style={{ fontSize: 15, fontWeight: '600', color: theme.textPrimary }}>
                            当前可用 {balance} 积分
                          </Text>
                          <Text style={{ fontSize: 13.5, color: theme.textSecondary }}>
                            和家长一起定个小目标，攒够积分就能兑换
                          </Text>
                        </View>
                      )}
                    </TactilePressable>
                  );
                })()}
              </View>

              {canAccessAijianziGeometry(auth.session?.user) && (
                <TactilePressable
                  accessibilityRole="button"
                  accessibilityLabel={AIJIANZI_GEOMETRY_TITLE}
                  haptic="light"
                  onPress={() => router.push('/aijianzi-geometry' as never)}
                  style={[
                    styles.cardBox,
                    isPhone && { paddingHorizontal: 20, paddingVertical: 16 },
                    {
                      backgroundColor: theme.bgSurface,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 14,
                    },
                  ]}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
                    <View
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: 12,
                        backgroundColor: theme.subjectExtraBg,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <FlatIcon name="play" size={16} color={theme.subjectExtra} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 16, fontWeight: '700', color: theme.textPrimary }} numberOfLines={1}>
                        {AIJIANZI_GEOMETRY_TITLE}
                      </Text>
                      <Text style={{ fontSize: 13, color: theme.textSecondary }} numberOfLines={1}>
                        打开课程视频
                      </Text>
                    </View>
                  </View>
                  <FlatIcon name="chevronRight" size={18} color={theme.textMuted} />
                </TactilePressable>
              )}
            </View>
            );
          })() : tab === 'profile' ? (() => {
            const balance = rewardsData?.balance ?? queueInfo.doneToday;
            const wishTitle = (settings.wishTitle ?? '').trim();
            const wishCost = settings.wishCost ?? 0;
            const hasWish = Boolean(wishTitle && wishCost > 0);
            const canRedeem = hasWish && balance >= wishCost;
            const wishPct = hasWish ? Math.min(100, Math.round((balance / wishCost) * 100)) : 0;
            const wishRemaining = hasWish ? Math.max(0, wishCost - balance) : 0;
            const accountDisplay =
              auth.session?.user.email ||
              auth.session?.user.phone ||
              '未登录 · 演示模式';
            const isDark = themeMode === 'dark';
            const profileCardSurface = [
              styles.cardBox,
              {
                backgroundColor: theme.bgSurface,
                borderRadius: radii.lg,
                ...(isDark
                  ? { borderWidth: 1, borderColor: theme.border, shadowOpacity: 0, elevation: 0 }
                  : { shadowOpacity: 0.045, shadowRadius: 14, shadowOffset: { width: 0, height: 5 }, elevation: 2 }),
              },
            ];
            return (
            <View style={{ gap: isPhone ? 14 : 18, paddingTop: isPhone ? 6 : 10 }}>
              {/* Unboxed Identity Header on Warm Paper */}
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 14,
                  paddingHorizontal: 4,
                  paddingVertical: 4,
                }}
              >
                <AccountAvatar
                  key={auth.session ? `${auth.base}:${auth.session.user.id}` : 'guest'}
                  badgeBorderColor={theme.bgPaper}
                  onOpenAccount={() => setAccountDrawer('account')}
                />
                <TactilePressable
                  accessibilityRole="button"
                  accessibilityHint="打开账号设置"
                  onPress={() => setAccountDrawer('account')}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 0, minHeight: 48 }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text
                      numberOfLines={1}
                      style={{ fontSize: 19, fontWeight: '700', color: theme.textPrimary, letterSpacing: -0.3 }}
                    >
                      {accountDisplay}
                    </Text>
                    {!auth.session ? (
                      <Text
                        numberOfLines={1}
                        style={{
                          fontSize: 13,
                          fontWeight: '600',
                          color: theme.accentGold,
                        }}
                      >
                        点击登录
                      </Text>
                    ) : null}
                  </View>
                  <View
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 15,
                      backgroundColor: theme.bgSubtle,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <FlatIcon name="chevronRight" size={16} color={theme.textSecondary} />
                  </View>
                </TactilePressable>
              </View>

              {/* Hero Card: Points Balance & Wish Goal */}
              <View style={[...profileCardSurface, { padding: isPhone ? 18 : 22, gap: 14 }]}>
                <View style={{ gap: 2 }}>
                  <Text style={{ fontSize: 13, fontWeight: '600', color: theme.textSecondary }}>当前可用积分</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
                    <Text
                      style={{
                        fontSize: 36,
                        fontWeight: '800',
                        color: theme.accentGold,
                        fontVariant: ['tabular-nums'],
                        letterSpacing: -0.8,
                        lineHeight: 42,
                      }}
                    >
                      {balance}
                    </Text>
                    <Text style={{ fontSize: 15, fontWeight: '700', color: theme.accentGold }}>分</Text>
                  </View>
                </View>

                {/* Active Wish Inset Panel */}
                <View
                  style={{
                    backgroundColor: theme.bgInset,
                    borderRadius: radii.md,
                    padding: 14,
                    gap: 10,
                  }}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                      <FlatIcon name="gift" size={16} color={theme.accentGold} />
                      <Text style={{ fontSize: 14.5, fontWeight: '700', color: theme.textPrimary }}>我的心愿</Text>
                    </View>
                    {hasWish ? (
                      <TactilePressable
                        haptic="none"
                        onPress={openWishModal}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: radii.pill,
                          backgroundColor: theme.bgSubtle,
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '600', color: theme.textSecondary }}>
                          调整心愿
                        </Text>
                      </TactilePressable>
                    ) : null}
                  </View>

                  {hasWish ? (
                    <View style={{ gap: 10 }}>
                      <Text style={{ fontSize: 17, fontWeight: '700', color: theme.textPrimary, lineHeight: 23 }}>
                        {wishTitle}
                      </Text>
                      <View style={{ gap: 6 }}>
                        <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.bgSubtle, overflow: 'hidden' }}>
                          <View
                            style={{
                              height: '100%',
                              width: `${wishPct}%`,
                              borderRadius: 3,
                              backgroundColor: canRedeem ? theme.stateGood : theme.accentGold,
                            }}
                          />
                        </View>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Text style={{ fontSize: 12.5, fontWeight: '600', color: canRedeem ? theme.stateGood : theme.textSecondary }}>
                            {canRedeem ? '积分已攒够，可以兑换啦' : `还差 ${wishRemaining} 分`}
                          </Text>
                          <Text style={{ fontSize: 13, fontWeight: '700', color: canRedeem ? theme.stateGood : theme.accentGold, fontVariant: ['tabular-nums'] }}>
                            {balance} / {wishCost} 分
                          </Text>
                        </View>
                      </View>

                      <TactilePressable
                        haptic="none"
                        disabled={!canRedeem || redeemingWish}
                        onPress={handleRedeemWish}
                        style={[
                          styles.heroActionBtn,
                          {
                            width: '100%',
                            height: 44,
                            borderRadius: 12,
                            backgroundColor: canRedeem ? theme.subjectChinese : theme.bgSubtle,
                            borderWidth: 0,
                            opacity: redeemingWish ? 0.65 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.heroActionText,
                            { fontSize: 15, color: canRedeem ? '#FFFFFF' : theme.textMuted },
                          ]}
                        >
                          {redeemingWish
                            ? '兑换中…'
                            : canRedeem
                              ? `立即兑换（-${wishCost} 分）`
                              : `还差 ${wishRemaining} 分可兑换`}
                        </Text>
                      </TactilePressable>
                    </View>
                  ) : (
                    <View style={{ gap: 10 }}>
                      <Text style={{ fontSize: 13, color: theme.textSecondary, lineHeight: 19 }}>
                        定个小目标，攒够积分就能在这里一键兑换
                      </Text>
                      <TactilePressable
                        haptic="none"
                        onPress={openWishModal}
                        style={[
                          styles.heroActionBtn,
                          {
                            width: '100%',
                            height: 40,
                            borderRadius: 12,
                            backgroundColor: theme.subjectChinese,
                            borderWidth: 0,
                          },
                        ]}
                      >
                        <Text style={[styles.heroActionText, { color: '#FFFFFF', fontSize: 14.5 }]}>设定心愿</Text>
                      </TactilePressable>
                    </View>
                  )}
                </View>
              </View>

              {/* Learning & Rewards Group */}
              <View
                style={[
                  ...profileCardSurface,
                  {
                    paddingVertical: 4,
                    paddingHorizontal: isPhone ? 16 : 20,
                  },
                ]}
              >
                {/* Row 1: 我的教材 */}
                <TactilePressable
                  haptic="none"
                  onPress={() => setTab('library')}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: 13,
                    minHeight: 54,
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: theme.subjectChineseBg, alignItems: 'center', justifyContent: 'center' }}>
                      <FlatIcon name="book" size={17} color={theme.subjectChinese} />
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: 15.5, fontWeight: '600', color: theme.textPrimary }}>我的教材</Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 13.5, color: theme.textSecondary, fontVariant: ['tabular-nums'] }}>
                      已添加 {enabledBookIds.size} 套
                    </Text>
                    <FlatIcon name="chevronRight" size={16} color={theme.textMuted} />
                  </View>
                </TactilePressable>

                <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.border, marginLeft: 46 }} />

                {/* Row 2: 每日目标 */}
                <TactilePressable
                  haptic="none"
                  onPress={openGoalModal}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: 13,
                    minHeight: 54,
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: theme.subjectPoemBg, alignItems: 'center', justifyContent: 'center' }}>
                      <FlatIcon name="sliders" size={17} color={theme.subjectPoem} />
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: 15.5, fontWeight: '600', color: theme.textPrimary }}>每日目标</Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 13.5, color: theme.textSecondary, fontVariant: ['tabular-nums'] }}>
                      {settings.dailyLimit} 张 · 新卡 {settings.newLimit}
                    </Text>
                    <FlatIcon name="chevronRight" size={16} color={theme.textMuted} />
                  </View>
                </TactilePressable>

                <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.border, marginLeft: 46 }} />

                {/* Row 3: 积分与兑换记录 */}
                <TactilePressable
                  haptic="none"
                  onPress={openHistoryModal}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: 13,
                    minHeight: 54,
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: theme.accentGoldBg, alignItems: 'center', justifyContent: 'center' }}>
                      <FlatIcon name="history" size={17} color={theme.accentGold} />
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: 15.5, fontWeight: '600', color: theme.textPrimary }}>积分与兑换记录</Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 13.5, color: theme.textMuted }}>查看明细</Text>
                    <FlatIcon name="chevronRight" size={16} color={theme.textMuted} />
                  </View>
                </TactilePressable>
              </View>

              {/* Preferences & About Group */}
              <View
                style={[
                  ...profileCardSurface,
                  {
                    paddingVertical: 4,
                    paddingHorizontal: isPhone ? 16 : 20,
                  },
                ]}
              >
                {/* Row 1: 深色模式 */}
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: 10,
                    minHeight: 54,
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: theme.bgSubtle, alignItems: 'center', justifyContent: 'center' }}>
                      <FlatIcon name={themeMode === 'dark' ? 'moon' : 'sun'} size={17} color={theme.textPrimary} />
                    </View>
                    <Text style={{ fontSize: 15.5, fontWeight: '600', color: theme.textPrimary }}>深色模式</Text>
                  </View>
                  <Switch
                    value={themeMode === 'dark'}
                    onValueChange={toggleTheme}
                    trackColor={{ false: theme.bgSubtle, true: theme.subjectChinese }}
                    thumbColor="#FFFFFF"
                  />
                </View>

                <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.border, marginLeft: 46 }} />

                {/* Row 2: 关于竹简 */}
                <TactilePressable
                  accessibilityRole="button"
                  onPress={() => setAboutOpen(true)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: 13,
                    minHeight: 54,
                    gap: 12,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: theme.bgSubtle, alignItems: 'center', justifyContent: 'center' }}>
                      <FlatIcon name="info" size={17} color={theme.textSecondary} />
                    </View>
                    <Text style={{ fontSize: 15.5, fontWeight: '600', color: theme.textPrimary }}>关于竹简</Text>
                  </View>
                  <FlatIcon name="chevronRight" size={16} color={theme.textMuted} />
                </TactilePressable>
              </View>
            </View>
            );
          })() : null}
          </View>
            </ScrollView>
          )}
        </View>

        {!isLandscapePad && !(tab === 'tutor' && tutorKeyboardOpen) && (
          <Animated.View
            pointerEvents={tab === 'tutor' && tutorDrawerActive ? 'none' : 'box-none'}
            style={[StyleSheet.absoluteFill, { zIndex: 20 }, tutorNavAnimStyle]}
          >
            <FloatingNav
              items={NAV_ITEMS}
              activeKey={tab === 'library' ? 'profile' : tab}
              onSelect={handleTabSelect}
              orientation="horizontal"
              theme={theme}
              compact={isPhone}
              showScrim={tab !== 'tutor'}
            />
          </Animated.View>
        )}
      </View>

      {/* Daily Card Goal Config Drawer */}
      <BottomSheetDrawer
        visible={goalModalOpen}
        isLandscapePad={isLandscapePad}
        theme={theme}
        title="每日目标"
        onClose={() => setGoalModalOpen(false)}
        footer={
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <TactilePressable
              style={[styles.heroActionBtn, { flex: 1, minWidth: 0, height: 48, backgroundColor: theme.bgSubtle, borderColor: theme.border }]}
              onPress={() => setGoalModalOpen(false)}
            >
              <Text style={[styles.heroActionText, { color: theme.textPrimary }]}>取消</Text>
            </TactilePressable>
            <TactilePressable
              style={[styles.heroActionBtn, { flex: 1, minWidth: 0, height: 48, backgroundColor: theme.subjectChinese, borderColor: theme.subjectChinese }]}
              onPress={() => void handleSaveDailyGoal()}
            >
              <Text style={[styles.heroActionText, { color: '#FFFFFF' }]}>保存</Text>
            </TactilePressable>
          </View>
        }
      >
            {/* Compact 2-Column Live Estimate */}
            <View
              style={{
                flexDirection: 'row',
                backgroundColor: theme.bgPaper,
                borderRadius: radii.lg,
                paddingVertical: 14,
                paddingHorizontal: 16,
                alignItems: 'center',
              }}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ fontSize: 12.5, color: theme.textSecondary, fontWeight: '500' }}>过完一轮</Text>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{ fontSize: 20, fontWeight: '700', color: theme.subjectChinese, fontVariant: ['tabular-nums'] }}
                >
                  {formatRoundEstimate(enabledTotalCards, draftNewLimit)}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 12, color: theme.textMuted }}>
                  共 {enabledTotalCards} 张 · 未学 {unlearnedAvailableCount}
                </Text>
              </View>
              <View style={{ width: 1, height: 42, backgroundColor: theme.border, marginHorizontal: 14 }} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ fontSize: 12.5, color: theme.textSecondary, fontWeight: '500' }}>每日预计用时</Text>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{ fontSize: 20, fontWeight: '700', color: theme.textPrimary, fontVariant: ['tabular-nums'] }}
                >
                  约 {Math.max(3, Math.round(draftDailyLimit / 3))} 分钟
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 12, color: theme.textMuted }}>
                  上限 {draftDailyLimit} 张 · 新卡 {draftNewLimit}
                </Text>
              </View>
            </View>

            {/* One-tap Pace Presets */}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {[
                { label: '轻松', daily: 15, fresh: 5 },
                { label: '标准', daily: 25, fresh: 10 },
                { label: '冲刺', daily: 40, fresh: 15 },
              ].map((preset) => {
                const active = draftDailyLimit === preset.daily && draftNewLimit === preset.fresh;
                return (
                  <TactilePressable
                    key={preset.label}
                    onPress={() => {
                      setDraftDailyLimit(preset.daily);
                      setDraftNewLimit(preset.fresh);
                    }}
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      borderRadius: radii.md,
                      alignItems: 'center',
                      gap: 2,
                      backgroundColor: active ? theme.subjectChinese : theme.bgSubtle,
                      borderWidth: 1,
                      borderColor: active ? theme.subjectChinese : theme.border,
                    }}
                  >
                    <Text style={{ fontSize: 14.5, fontWeight: '700', color: active ? '#FFFFFF' : theme.textPrimary }}>
                      {preset.label}
                    </Text>
                    <Text style={{ fontSize: 12, color: active ? 'rgba(255,255,255,0.82)' : theme.textSecondary, fontVariant: ['tabular-nums'] }}>
                      {preset.daily}卡 / {preset.fresh}新
                    </Text>
                  </TactilePressable>
                );
              })}
            </View>

            {/* Clean Stepper Rows */}
            <View
              style={{
                backgroundColor: theme.bgPaper,
                borderRadius: radii.lg,
                paddingHorizontal: 16,
              }}
            >
              {/* Row 1: Daily Total Limit */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 13 }}>
                <View style={{ gap: 2, flex: 1, paddingRight: 12 }}>
                  <Text style={{ fontSize: 15.5, fontWeight: '600', color: theme.textPrimary }}>每日总上限</Text>
                  <Text style={{ fontSize: 12.5, color: theme.textMuted }}>到期复习 + 新卡</Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <TactilePressable
                    accessibilityLabel="减少每日总上限"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 18,
                      backgroundColor: theme.bgSurface,
                      borderWidth: 1,
                      borderColor: theme.border,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    onPress={() => {
                      const next = Math.max(1, draftDailyLimit - 1);
                      setDraftDailyLimit(next);
                      if (draftNewLimit > next) setDraftNewLimit(next);
                    }}
                  >
                    <Text style={{ fontSize: 18, fontWeight: '600', color: theme.textPrimary, lineHeight: 20 }}>−</Text>
                  </TactilePressable>
                  <TextInput
                    accessibilityLabel="每日总上限数值"
                    value={String(draftDailyLimit)}
                    onChangeText={(v) => {
                      const n = parseInt(v.replace(/[^0-9]/g, ''), 10);
                      if (!Number.isNaN(n)) {
                        const c = Math.min(200, Math.max(1, n));
                        setDraftDailyLimit(c);
                        if (draftNewLimit > c) setDraftNewLimit(c);
                      } else if (v === '') {
                        setDraftDailyLimit(0);
                      }
                    }}
                    keyboardType="number-pad"
                    style={{
                      width: 56,
                      height: 36,
                      borderRadius: radii.sm,
                      backgroundColor: theme.bgSurface,
                      borderWidth: 1,
                      borderColor: theme.border,
                      textAlign: 'center',
                      fontSize: 16,
                      fontWeight: '700',
                      color: theme.textPrimary,
                      fontVariant: ['tabular-nums'],
                    }}
                  />
                  <TactilePressable
                    accessibilityLabel="增加每日总上限"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 18,
                      backgroundColor: theme.bgSurface,
                      borderWidth: 1,
                      borderColor: theme.border,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    onPress={() => setDraftDailyLimit(Math.min(200, draftDailyLimit + 1))}
                  >
                    <Text style={{ fontSize: 18, fontWeight: '600', color: theme.textPrimary, lineHeight: 20 }}>+</Text>
                  </TactilePressable>
                </View>
              </View>

              <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.border }} />

              {/* Row 2: Daily New Limit */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 13 }}>
                <View style={{ gap: 2, flex: 1, paddingRight: 12 }}>
                  <Text style={{ fontSize: 15.5, fontWeight: '600', color: theme.textPrimary }}>每日新卡</Text>
                  <Text style={{ fontSize: 12.5, color: theme.textMuted }}>决定过一轮的速度</Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <TactilePressable
                    accessibilityLabel="减少每日新卡"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 18,
                      backgroundColor: theme.bgSurface,
                      borderWidth: 1,
                      borderColor: theme.border,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    onPress={() => setDraftNewLimit(Math.max(0, draftNewLimit - 1))}
                  >
                    <Text style={{ fontSize: 18, fontWeight: '600', color: theme.textPrimary, lineHeight: 20 }}>−</Text>
                  </TactilePressable>
                  <TextInput
                    accessibilityLabel="每日新卡数值"
                    value={String(draftNewLimit)}
                    onChangeText={(v) => {
                      const n = parseInt(v.replace(/[^0-9]/g, ''), 10);
                      if (!Number.isNaN(n)) {
                        const c = Math.min(100, Math.min(Math.max(1, draftDailyLimit), Math.max(0, n)));
                        setDraftNewLimit(c);
                      } else if (v === '') {
                        setDraftNewLimit(0);
                      }
                    }}
                    keyboardType="number-pad"
                    style={{
                      width: 56,
                      height: 36,
                      borderRadius: radii.sm,
                      backgroundColor: theme.bgSurface,
                      borderWidth: 1,
                      borderColor: theme.border,
                      textAlign: 'center',
                      fontSize: 16,
                      fontWeight: '700',
                      color: theme.textPrimary,
                      fontVariant: ['tabular-nums'],
                    }}
                  />
                  <TactilePressable
                    accessibilityLabel="增加每日新卡"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 18,
                      backgroundColor: theme.bgSurface,
                      borderWidth: 1,
                      borderColor: theme.border,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    onPress={() => {
                      const next = Math.min(100, draftNewLimit + 1);
                      setDraftNewLimit(next);
                      if (next > draftDailyLimit) setDraftDailyLimit(Math.min(200, next));
                    }}
                  >
                    <Text style={{ fontSize: 18, fontWeight: '600', color: theme.textPrimary, lineHeight: 20 }}>+</Text>
                  </TactilePressable>
                </View>
              </View>
            </View>

      </BottomSheetDrawer>

      {/* Wish Goal Config Drawer */}
      <BottomSheetDrawer
        visible={wishModalOpen}
        isLandscapePad={isLandscapePad}
        theme={theme}
        title="心愿目标"
        subtitle="随时可调整目标和所需积分"
        onClose={() => setWishModalOpen(false)}
        footer={
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <TactilePressable
              style={[styles.heroActionBtn, { flex: 1, minWidth: 0, height: 48, backgroundColor: theme.bgSubtle, borderColor: theme.border }]}
              onPress={() => setWishModalOpen(false)}
            >
              <Text style={[styles.heroActionText, { color: theme.textPrimary }]}>取消</Text>
            </TactilePressable>
            <TactilePressable
              style={[styles.heroActionBtn, { flex: 1, minWidth: 0, height: 48, backgroundColor: theme.subjectChinese, borderColor: theme.subjectChinese }]}
              onPress={() => void handleSaveWishGoal()}
            >
              <Text style={[styles.heroActionText, { color: '#FFFFFF' }]}>保存</Text>
            </TactilePressable>
          </View>
        }
      >
            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 13.5, fontWeight: '600', color: theme.textSecondary }}>想兑换什么心愿</Text>
              <TextInput
                value={draftWishTitle}
                onChangeText={setDraftWishTitle}
                placeholder="例：看一场电影、买一本喜欢的书"
                placeholderTextColor={theme.textMuted}
                maxLength={40}
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.bgPaper,
                    borderColor: theme.border,
                    color: theme.textPrimary,
                    fontSize: 15.5,
                  },
                ]}
              />
            </View>

            <View style={{ gap: 10 }}>
              <Text style={{ fontSize: 13.5, fontWeight: '600', color: theme.textSecondary }}>需要多少积分</Text>
              <TextInput
                value={draftWishCost}
                onChangeText={(v) => setDraftWishCost(v.replace(/[^0-9]/g, ''))}
                placeholder="50"
                placeholderTextColor={theme.textMuted}
                keyboardType="number-pad"
                maxLength={5}
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.bgPaper,
                    borderColor: theme.border,
                    color: theme.textPrimary,
                    fontSize: 16,
                    fontWeight: '700',
                    fontVariant: ['tabular-nums'],
                  },
                ]}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {[30, 50, 100, 200].map((preset) => {
                  const active = draftWishCost === String(preset);
                  return (
                    <TactilePressable
                      key={preset}
                      onPress={() => setDraftWishCost(String(preset))}
                      style={{
                        flex: 1,
                        paddingVertical: 8,
                        borderRadius: radii.md,
                        alignItems: 'center',
                        backgroundColor: active ? theme.subjectChinese : theme.bgSubtle,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13.5,
                          fontWeight: '700',
                          color: active ? '#FFFFFF' : theme.textSecondary,
                          fontVariant: ['tabular-nums'],
                        }}
                      >
                        {preset} 分
                      </Text>
                    </TactilePressable>
                  );
                })}
              </View>
            </View>

            {Boolean((settings.wishTitle ?? '').trim()) && (
              <TactilePressable
                onPress={() => void handleClearWishGoal()}
                style={{ alignSelf: 'flex-start', paddingVertical: 2 }}
              >
                <Text style={{ fontSize: 13, color: theme.textMuted }}>清空当前心愿</Text>
              </TactilePressable>
            )}
      </BottomSheetDrawer>

      {/* Points & Redemption History Drawer */}
      <BottomSheetDrawer
        visible={historyModalOpen}
        isLandscapePad={isLandscapePad}
        theme={theme}
        title="积分与兑换记录"
        heightRatio={0.76}
        onClose={() => setHistoryModalOpen(false)}
        onEndReached={() => {
          void loadHistoryPage(historyFilter, false);
        }}
        headerExtra={
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {(
              [
                { key: 'all', label: '全部明细' },
                { key: 'redemptions', label: '兑换记录' },
              ] as const
            ).map((item) => {
              const active = historyFilter === item.key;
              return (
                <TactilePressable
                  key={item.key}
                  onPress={() => {
                    setHistoryFilter(item.key);
                    if (item.key === 'all' && ledgerItems.length === 0) {
                      void loadHistoryPage('all', true);
                    } else if (item.key === 'redemptions' && redemptionItems.length === 0) {
                      void loadHistoryPage('redemptions', true);
                    }
                  }}
                  style={{
                    flex: 1,
                    paddingVertical: 8,
                    borderRadius: radii.md,
                    alignItems: 'center',
                    backgroundColor: active ? theme.subjectChinese : theme.bgSubtle,
                  }}
                >
                  <Text style={{ fontSize: 14, fontWeight: '600', color: active ? '#FFFFFF' : theme.textSecondary }}>
                    {item.label}
                  </Text>
                </TactilePressable>
              );
            })}
          </View>
        }
      >
            <View>
              {historyFilter === 'all' ? (
                ledgerItems.length === 0 && !ledgerLoading ? (
                  <Text style={{ fontSize: 14, color: theme.textMuted, textAlign: 'center', paddingVertical: 36 }}>
                    暂无积分记录，完成复习后会自动累计积分
                  </Text>
                ) : (
                  <>
                    {ledgerItems.map((entry, idx) => {
                      const isPositive = entry.delta >= 0;
                      return (
                        <View
                          key={entry.id}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            paddingVertical: 12,
                            gap: 12,
                            borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                            borderTopColor: theme.border,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                            <Text numberOfLines={1} style={{ fontSize: 14.5, fontWeight: '600', color: theme.textPrimary }}>
                              {entry.reason}
                            </Text>
                            <Text style={{ fontSize: 12, color: theme.textMuted, fontVariant: ['tabular-nums'] }}>
                              {formatLedgerTime(entry.createdAt)}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontSize: 15.5,
                              fontWeight: '700',
                              color: isPositive ? theme.stateGood : theme.accentGold,
                              fontVariant: ['tabular-nums'],
                            }}
                          >
                            {isPositive ? `+${entry.delta}` : `${entry.delta}`} 分
                          </Text>
                        </View>
                      );
                    })}
                    {ledgerLoading ? (
                      <View style={{ paddingVertical: 16, alignItems: 'center' }}>
                        <ActivityIndicator size="small" color={theme.subjectChinese} />
                      </View>
                    ) : ledgerItems.length > 0 && !ledgerHasMore ? (
                      <Text style={{ fontSize: 12.5, color: theme.textMuted, textAlign: 'center', paddingVertical: 14 }}>
                        已显示全部记录
                      </Text>
                    ) : null}
                  </>
                )
              ) : redemptionItems.length === 0 && !redemptionLoading ? (
                <Text style={{ fontSize: 14, color: theme.textMuted, textAlign: 'center', paddingVertical: 36 }}>
                  还没有兑换记录，攒够积分就能实现心愿啦
                </Text>
              ) : (
                <>
                  {redemptionItems.map((rd, idx) => (
                    <View
                      key={rd.id}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingVertical: 12,
                        gap: 12,
                        borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                        borderTopColor: theme.border,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                        <Text numberOfLines={1} style={{ fontSize: 14.5, fontWeight: '600', color: theme.textPrimary }}>
                          {rd.rewardTitle}
                        </Text>
                        <Text style={{ fontSize: 12, color: theme.textMuted, fontVariant: ['tabular-nums'] }}>
                          {formatLedgerTime(rd.createdAt)} · {rd.status === 'fulfilled' ? '已兑换' : rd.status === 'rejected' ? '已退回' : '待核销'}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 15.5, fontWeight: '700', color: theme.accentGold, fontVariant: ['tabular-nums'] }}>
                        -{rd.cost} 分
                      </Text>
                    </View>
                  ))}
                  {redemptionLoading ? (
                    <View style={{ paddingVertical: 16, alignItems: 'center' }}>
                      <ActivityIndicator size="small" color={theme.subjectChinese} />
                    </View>
                  ) : redemptionItems.length > 0 && !redemptionHasMore ? (
                    <Text style={{ fontSize: 12.5, color: theme.textMuted, textAlign: 'center', paddingVertical: 14 }}>
                      已显示全部记录
                    </Text>
                  ) : null}
                </>
              )}
            </View>
      </BottomSheetDrawer>

      <AboutReviewDrawer
        visible={aboutOpen}
        isLandscapePad={isLandscapePad}
        theme={theme}
        onClose={() => setAboutOpen(false)}
      />

      {/* Account Drawer */}
      <BottomSheetDrawer
        visible={
          accountDrawer === 'account' ||
          (accountDrawer === 'tutor-login' && (!auth.session || auth.session.user.mustChangePassword))
        }
        isLandscapePad={isLandscapePad}
        theme={theme}
        title={accountDrawer === 'tutor-login' ? '登录账号' : '账号'}
        onClose={() => setAccountDrawer(null)}
      >
        <AccountSheetContent inSheet />
      </BottomSheetDrawer>

      {/* Add Textbook Picker Drawer */}
      <AddTextbookDrawer
        visible={addBookDrawerOpen}
        isLandscapePad={isLandscapePad}
        theme={theme}
        books={activeBooks}
        enabledIds={enabledBookIds}
        subjectColorKeyMap={subjectColorKeyMap}
        bookProgressMap={bookProgressMap}
        onToggleBook={(bookId) => void toggleTextbookEnabled(bookId)}
        onClose={handleCloseAddBookDrawer}
      />

      {/* Exam Unit Cram Picker Drawer */}
      <CramModal
        visible={cramModalOpen}
        isLandscapePad={isLandscapePad}
        onClose={() => setCramModalOpen(false)}
        onStartSession={startCramStudy}
        theme={theme}
        subjects={subjects}
        textbooks={activeBooks}
        enabledBookIds={enabledBookIds}
        nodes={nodes}
        cards={cards}
        states={states}
        sessions={cramSessions}
        cardHistory={cramHistory}
        authBase={auth.base}
        authToken={auth.session?.token}
        onDataChanged={reloadLocal}
      />

      {/* Textbook Directory Drawer (Right Drawer on Pad Landscape, Bottom Sheet on Portrait/Phone) */}
      <TextbookDrawer
        visible={Boolean(drawerBook)}
        isLandscapePad={isLandscapePad}
        theme={theme}
        stageBadgeText={drawerBook ? `${STAGE_LABELS[drawerBook.stage]} · ${drawerBook.gradeLabel || '通用'}` : ''}
        stageBadgeBg={drawerBook ? getSubjectPalette(subjectMap.get(drawerBook.subjectId)?.colorKey ?? drawerBook.subjectId, theme).bg : theme.bgSubtle}
        stageBadgeFg={drawerBook ? getSubjectPalette(subjectMap.get(drawerBook.subjectId)?.colorKey ?? drawerBook.subjectId, theme).fg : theme.textSecondary}
        cardCountText={drawerBook ? `共 ${drawerBook.cardCount} 张卡` : ''}
        title={drawerBook?.title ?? ''}
        onClose={handleCloseDrawer}
      >
        {(() => {
          const bookCardIdSet = new Set(
            drawerBook ? activeCards.filter((c) => c.textbookId === drawerBook.id).map((c) => c.id) : [],
          );
          const deferredInBookCount = [...bookCardIdSet].filter((id) => deferredCardIds.has(id)).length;
          if (deferredInBookCount === 0) return null;
          return (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: radii.md,
                backgroundColor: theme.stateFuzzyBg,
              }}
            >
              <Text style={{ fontSize: 13.5, fontWeight: '600', color: theme.stateFuzzy, flex: 1 }}>
                有 {deferredInBookCount} 张「暂未学」卡片已跳过
              </Text>
              <TactilePressable
                style={{
                  paddingHorizontal: 12,
                  height: 30,
                  borderRadius: radii.pill,
                  backgroundColor: theme.bgSurface,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                onPress={() => void handleRestoreAllDeferredInBook(bookCardIdSet)}
              >
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: theme.stateFuzzy }}>全部恢复</Text>
              </TactilePressable>
            </View>
          );
        })()}

        {drawerBookNodes.map((n) => {
          const nodeCards = activeCards.filter((c) => c.nodeId === n.id);
          const nodeDisabled = disabledNodeIds.has(n.id);
          return (
            <View key={n.id} style={[styles.nodeGroup, { borderColor: theme.border, marginBottom: 0 }]}>
              <View
                style={[
                  styles.nodeHeader,
                  {
                    backgroundColor: theme.bgSubtle,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.nodeTitle,
                    { color: nodeDisabled ? theme.textMuted : theme.textPrimary, flex: 1 },
                  ]}
                >
                  {n.title}（{nodeCards.length}）
                </Text>
                <TactilePressable
                  accessibilityLabel={nodeDisabled ? `开启 ${n.title}` : `关闭 ${n.title}`}
                  onPress={() => void toggleNodeEnabled(n.id)}
                  style={{
                    height: 26,
                    paddingHorizontal: 10,
                    borderRadius: 13,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    backgroundColor: nodeDisabled ? theme.bgPaper : theme.subjectChineseBg,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: nodeDisabled ? theme.borderStrong : theme.stateGoodBorder,
                  }}
                >
                  {!nodeDisabled && <FlatIcon name="check" size={12} color={theme.subjectChinese} strokeWidth={2.5} />}
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: '600',
                      color: nodeDisabled ? theme.textMuted : theme.subjectChinese,
                    }}
                  >
                    {nodeDisabled ? '未学到' : '已开启'}
                  </Text>
                </TactilePressable>
              </View>
              {nodeCards.map((c) => {
                const isExpanded = expandedCardId === c.id;
                const isDeferred = deferredCardIds.has(c.id);
                const label = String(c.answer.hanzi ?? c.answer.word ?? c.prompt.title ?? c.prompt.question ?? c.id);
                const sub = String(c.prompt.pinyin ?? c.prompt.zh ?? c.prompt.author ?? '');
                return (
                  <View
                    key={c.id}
                    style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border }}
                  >
                    <Pressable
                      style={({ pressed }) => [
                        styles.drawerCardItem,
                        { borderTopWidth: 0, opacity: isDeferred ? 0.72 : 1 },
                        pressed && { backgroundColor: theme.bgPaper },
                      ]}
                      onPress={() => setExpandedCardId(isExpanded ? null : c.id)}
                    >
                      <View style={styles.bookRow}>
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <Text style={[styles.nodeCardText, { color: theme.textPrimary }]}>{label}</Text>
                          {Boolean(sub) && <Text style={[styles.bookMeta, { color: theme.textSecondary, marginTop: 2 }]}>{sub}</Text>}
                        </View>
                        {isDeferred ? (
                          <TactilePressable
                            accessibilityLabel={`恢复 ${label}`}
                            onPress={(e) => {
                              e.stopPropagation?.();
                              void handleRestoreDeferredCard(c.id);
                            }}
                            style={{
                              height: 26,
                              paddingHorizontal: 10,
                              borderRadius: 13,
                              backgroundColor: theme.stateFuzzyBg,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.stateFuzzy }}>暂未学 · 恢复</Text>
                          </TactilePressable>
                        ) : (
                          <View
                            accessibilityLabel={`熟练度 ${states[c.id]?.box ?? 0} / 5`}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                          >
                            {[1, 2, 3, 4, 5].map((lv) => {
                              const filled = (states[c.id]?.box ?? 0) >= lv;
                              return (
                                <View
                                  key={lv}
                                  style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: 3,
                                    backgroundColor: filled ? theme.subjectChinese : theme.borderStrong,
                                    opacity: filled ? 1 : 0.45,
                                  }}
                                />
                              );
                            })}
                          </View>
                        )}
                      </View>
                      {isExpanded && (
                        <View style={[styles.exampleBox, { backgroundColor: theme.bgPaper, marginTop: 10, gap: 8 }]}>
                          {c.templateType === 'poem' && Array.isArray(c.prompt.lines) && (
                            <Text style={{ fontSize: 15, lineHeight: 24, color: theme.textPrimary }}>
                              {(c.prompt.lines as string[]).join('\n')}
                            </Text>
                          )}
                          {(() => {
                            const extraText = String(c.answer.meaning ?? c.answer.keywordNote ?? c.answer.example ?? c.answer.answer ?? '').trim();
                            const hasPhonetic = c.templateType === 'english' && Boolean(c.answer.pos || c.answer.phonetic);
                            if (!extraText && hasPhonetic) return null;
                            return (
                              <Text style={{ fontSize: 13.5, lineHeight: 21, color: theme.textSecondary }}>
                                {extraText || '暂无补充释义'}
                              </Text>
                            );
                          })()}
                          {c.templateType === 'english' && Boolean(c.answer.pos || c.answer.phonetic) && (
                            <Text style={{ fontSize: 14, fontWeight: '500', color: theme.subjectEnglish, letterSpacing: 0.2 }}>
                              {[c.answer.pos, c.answer.phonetic].filter(Boolean).join('  ')}
                            </Text>
                          )}
                          {c.templateType === 'english' && (
                            <TactilePressable
                              style={[styles.btnSoft, { alignSelf: 'flex-start', height: 34, paddingHorizontal: 12, backgroundColor: theme.bgSurface, borderColor: theme.border }]}
                              onPress={() => void handleSpeakCard(c)}
                            >
                              <FlatIcon name="volume" size={14} color={theme.textPrimary} />
                              <Text style={[styles.btnSoftText, { color: theme.textPrimary, fontSize: 12.5 }]}>朗读</Text>
                            </TactilePressable>
                          )}
                        </View>
                      )}
                    </Pressable>
                  </View>
                );
              })}
            </View>
          );
        })}
      </TextbookDrawer>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bgPaper },
  shell: { flex: 1, flexDirection: 'row' },
  navRail: {
    width: 88,
    backgroundColor: colors.bgSurface,
    borderRightWidth: 1,
    borderRightColor: colors.border,
    alignItems: 'center',
    paddingVertical: 18,
    gap: 10,
  },
  navBottom: {
    height: 64,
    backgroundColor: colors.bgSurface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
  },
  brandMark: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: colors.subjectChinese,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  brandMarkText: { color: '#FFFFFF', fontSize: 18, fontWeight: '700' },
  navItem: {
    minWidth: 68,
    minHeight: 48,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    gap: 4,
  },
  navItemActive: { backgroundColor: colors.subjectChineseBg },
  navLabel: { fontSize: 11.5, color: colors.textSecondary, fontWeight: '500' },
  navLabelActive: { color: colors.subjectChinese, fontWeight: '600' },

  main: { flex: 1 },
  mainInner: { paddingHorizontal: 32, paddingTop: 22, paddingBottom: 40, maxWidth: 1060, width: '100%', alignSelf: 'center' },
  utilityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 22,
    gap: 12,
  },
  brandLogo: {
    width: 32,
    height: 32,
    borderRadius: 9,
  },
  utilIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#1B2226',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
  pageTitle: { fontSize: 31, fontWeight: '700', color: colors.textPrimary, letterSpacing: -0.3 },
  pageSub: { fontSize: 16, color: colors.textSecondary, marginTop: 6, lineHeight: 24 },
  sectionTitle: { fontSize: 20, fontWeight: '700', color: colors.textPrimary, marginBottom: 6 },
  bodyText: { fontSize: 16.5, color: colors.textSecondary, lineHeight: 25 },

  statusBanner: {
    backgroundColor: colors.bgSurface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: 16,
    paddingVertical: 11,
    marginBottom: 18,
  },
  statusBannerText: { fontSize: 15, color: colors.textSecondary },

  cardBox: {
    backgroundColor: colors.bgSurface,
    borderRadius: radii.xl,
    padding: 24,
    shadowColor: '#1B2226',
    shadowOpacity: 0.055,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
  },
  metricsRow: { flexDirection: 'row', gap: 28, flexWrap: 'wrap' },
  metricItem: { minWidth: 96 },
  metricNum: { fontSize: 38, fontWeight: '700', color: colors.textPrimary },
  metricLbl: { fontSize: 14.5, color: colors.textSecondary, marginTop: 4 },

  btnPrimary: {
    backgroundColor: colors.subjectChinese,
    borderRadius: radii.md,
    height: 48,
    paddingHorizontal: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 17, fontWeight: '600' },
  btnSoft: {
    backgroundColor: colors.bgSubtle,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    height: 44,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  btnSoftText: { color: colors.textPrimary, fontSize: 15.5, fontWeight: '500' },
  heroActionBtn: {
    height: 50,
    minWidth: 144,
    paddingHorizontal: 22,
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  heroActionText: { fontSize: 16.5, fontWeight: '600' },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 11,
    backgroundColor: colors.bgSurface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Study Mode (Zero-Jump Fixed Frame)
  studyWrap: { flex: 1, paddingHorizontal: 32, paddingVertical: 16 },
  studyTopBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, marginBottom: 14 },
  progressWrap: { flex: 1, maxWidth: 420, flexDirection: 'row', alignItems: 'center', gap: 12 },
  progressTrack: { flex: 1, height: 8, borderRadius: radii.pill, backgroundColor: colors.bgSubtle, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.stateGood, borderRadius: radii.pill },
  progressText: { fontSize: 15, fontWeight: '600', color: colors.textSecondary },
  studyCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  flashcardShadow: {
    width: '100%',
    maxWidth: 720,
    backgroundColor: colors.bgSurface,
    borderRadius: radii.xl,
    shadowColor: '#1B2226',
    shadowOpacity: 0.09,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 10 },
    elevation: 5,
  },
  flashcardInner: {
    flex: 1,
    borderRadius: radii.xl,
    overflow: 'hidden',
  },
  cardMetaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 },
  badge: { paddingHorizontal: 11, paddingVertical: 5, borderRadius: radii.pill },
  badgeText: { fontSize: 13.5, fontWeight: '600' },
  metaText: { fontSize: 14, color: colors.textMuted, flexShrink: 1 },

  promptZone: { height: 136, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  promptZoneCompact: { height: 92 },
  promptPinyin: { fontSize: 32, fontWeight: '500', color: colors.subjectChinese, letterSpacing: 2 },
  promptMain: { fontSize: 32, fontWeight: '700', color: colors.textPrimary, textAlign: 'center' },
  promptHint: { fontSize: 15.5, color: colors.textSecondary, marginTop: 6, textAlign: 'center' },
  poemTitle: { fontSize: 25, textAlign: 'center', fontWeight: '700', color: colors.textPrimary },
  poemAuthorText: { marginTop: 8, fontSize: 14.5, fontWeight: '500' },

  divider: { height: 1, backgroundColor: colors.border, width: '100%' },
  dividerDashed: { backgroundColor: 'transparent', borderTopWidth: 1, borderStyle: 'dashed', borderTopColor: colors.border },

  answerZone: { flex: 1 },
  answerZoneInner: { flexGrow: 1, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 16, paddingBottom: 24 },
  placeholderText: { marginTop: 'auto', marginBottom: 'auto', fontSize: 16, color: colors.textMuted, textAlign: 'center' },
  ansHanzi: { fontSize: 54, fontWeight: '700', color: colors.textPrimary, letterSpacing: 6, marginBottom: 10 },
  ansWord: { fontSize: 44, fontWeight: '700', color: colors.textPrimary, marginBottom: 4 },
  ansPhonetic: { fontSize: 17, color: colors.textSecondary, marginBottom: 12 },
  ansMeaning: { fontSize: 18, color: colors.textPrimary, lineHeight: 29, textAlign: 'center' },
  qaAnswerMain: { fontSize: 31, fontWeight: '700', color: colors.textPrimary, textAlign: 'center', lineHeight: 42 },
  exampleBox: {
    width: '100%',
    marginTop: 12,
    padding: 14,
    backgroundColor: colors.bgPaper,
    borderRadius: radii.sm,
  },
  exampleText: { fontSize: 15.5, color: colors.textSecondary, lineHeight: 24 },
  poemLineBox: {
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 14,
    backgroundColor: colors.bgPaper,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  poemLineMasked: { backgroundColor: colors.bgSubtle, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.borderStrong },
  poemLineText: { fontSize: 22, color: colors.textPrimary, textAlign: 'center', lineHeight: 34 },
  poemLineMaskedText: { fontSize: 14.5, color: colors.textMuted, textAlign: 'center' },
  poemNotesSection: {
    width: '100%',
    marginTop: 10,
    paddingTop: 14,
    borderTopWidth: 1,
    gap: 10,
  },
  poemSectionLabel: { fontSize: 13.5, fontWeight: '700', letterSpacing: 0.5 },
  poemNotesCard: {
    padding: 14,
    borderRadius: radii.sm,
    borderWidth: 1,
    gap: 6,
  },
  poemNoteItem: { fontSize: 15.5, lineHeight: 24 },

  studyActions: { width: '100%', maxWidth: 720, height: 68, alignSelf: 'center', marginTop: 16, flexDirection: 'row', gap: 10 },
  flipBtn: {
    flex: 1,
    height: 68,
    borderRadius: 18,
    backgroundColor: colors.bgSurface,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#1B2226',
    shadowOpacity: 0.06,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  flipBtnText: { fontSize: 17.5, fontWeight: '700', color: colors.subjectChinese },
  rateBtn: {
    flex: 1,
    height: 68,
    borderRadius: 18,
    borderWidth: 1,
    borderBottomWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    shadowColor: '#1B2226',
    shadowOpacity: 0.09,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  rateForgot: { backgroundColor: colors.stateForgotBg },
  rateFuzzy: { backgroundColor: colors.stateFuzzyBg },
  rateGood: { backgroundColor: colors.subjectChinese },
  rateMain: { fontSize: 17.5, fontWeight: '700' },
  rateSub: { fontSize: 12.5, fontWeight: '500' },

  doneIconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.stateGoodBg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  doneTitle: { fontSize: 27, fontWeight: '700', color: colors.textPrimary },
  doneSub: { fontSize: 16, color: colors.textSecondary, marginTop: 8, textAlign: 'center' },

  // Library
  libraryScreen: {
    flex: 1,
  },
  stagePill: {
    paddingHorizontal: 15,
    paddingVertical: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.bgSurface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  stagePillActive: { backgroundColor: colors.textPrimary, borderColor: colors.textPrimary },
  stagePillText: { fontSize: 14.5, color: colors.textSecondary, fontWeight: '500' },
  stagePillTextActive: { color: colors.bgSurface, fontWeight: '600' },
  libSplit: { flexDirection: 'row', gap: 20, alignItems: 'flex-start' },
  bookCard: {
    backgroundColor: colors.bgSurface,
    borderRadius: radii.xl,
    padding: 18,
    gap: 8,
    shadowColor: '#1B2226',
    shadowOpacity: 0.055,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  bookCardSelected: { borderColor: colors.subjectChinese },
  bookRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  bookTitle: { fontSize: 17, fontWeight: '600', color: colors.textPrimary },
  bookMeta: { fontSize: 14, color: colors.textSecondary },
  nodeGroup: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, overflow: 'hidden', marginBottom: 12 },
  nodeHeader: { backgroundColor: colors.bgSubtle, paddingHorizontal: 14, paddingVertical: 11 },
  nodeTitle: { fontSize: 15.5, fontWeight: '600', color: colors.textPrimary },
  nodeCardRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  nodeCardText: { fontSize: 16.5, color: colors.textPrimary, fontWeight: '500' },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.bgPaper,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.textPrimary,
  },
  modalMask: {
    flex: 1,
    backgroundColor: 'rgba(20, 22, 26, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  dashboardGrid: { flexDirection: 'row', gap: 18, alignItems: 'stretch' },
  streakRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 18, marginBottom: 6 },
  streakDot: { width: 34, height: 34, borderRadius: 17, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  scopeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  scopeTile: {
    borderRadius: radii.lg,
    padding: 16,
    gap: 6,
    shadowColor: '#1B2226',
    shadowOpacity: 0.045,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 5 },
    elevation: 2,
  },
  drawerOverlay: { flex: 1, backgroundColor: 'rgba(20, 22, 26, 0.42)' },
  drawerOverlayBottom: { justifyContent: 'flex-end' },
  drawerOverlayRight: { flexDirection: 'row', justifyContent: 'flex-end' },
  drawerPanelBottom: {
    height: '82%',
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderTopWidth: 1,
    overflow: 'hidden',
  },
  drawerPanelRight: {
    width: '56%',
    maxWidth: 560,
    height: '100%',
    borderLeftWidth: 1,
    overflow: 'hidden',
  },
  sheetHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginTop: 10,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  drawerCardItem: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
});

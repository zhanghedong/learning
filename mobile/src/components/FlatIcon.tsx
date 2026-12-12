import React from 'react';
import {
  AlignLeft,
  ArrowDown,
  Award,
  BookOpen,
  CalendarDays,
  Camera,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Flag,
  Gift,
  Image as ImageIcon,
  Info,
  Lock,
  MessageCircle,
  Moon,
  NotebookPen,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  User,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react-native';
import { colors } from '../theme/tokens';

export type FlatIconName =
  | 'sun'
  | 'calendarDays'
  | 'messageCircle'
  | 'book'
  | 'user'
  | 'play'
  | 'volume'
  | 'volumeOff'
  | 'close'
  | 'check'
  | 'checkCircle'
  | 'refresh'
  | 'back'
  | 'chevronRight'
  | 'lock'
  | 'moon'
  | 'notebook'
  | 'award'
  | 'flag'
  | 'sliders'
  | 'plus'
  | 'gift'
  | 'history'
  | 'sparkles'
  | 'camera'
  | 'image'
  | 'send'
  | 'stop'
  | 'thumbsUp'
  | 'thumbsDown'
  | 'trash'
  | 'menu'
  | 'arrowDown'
  | 'pin'
  | 'pinOff'
  | 'pencil'
  | 'copy'
  | 'search'
  | 'info';

interface FlatIconProps {
  name: FlatIconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
}

/**
 * Crisp vector icon system powered by lucide-react-native + react-native-svg.
 * Consistent optical weight across iPhone, iPad, Android phones, and Android tablets.
 */
export function FlatIcon({
  name,
  size = 20,
  color = colors.textPrimary,
  strokeWidth = 1.9,
}: FlatIconProps) {
  switch (name) {
    case 'sun':
      return <Sun size={size} color={color} strokeWidth={strokeWidth} />;
    case 'calendarDays':
      return <CalendarDays size={size} color={color} strokeWidth={strokeWidth} />;
    case 'messageCircle':
      return <MessageCircle size={size} color={color} strokeWidth={strokeWidth} />;
    case 'moon':
      return <Moon size={size} color={color} strokeWidth={strokeWidth} />;
    case 'book':
      return <BookOpen size={size} color={color} strokeWidth={strokeWidth} />;
    case 'user':
      return <User size={size} color={color} strokeWidth={strokeWidth} />;
    case 'play':
      return <Play size={size} color={color} strokeWidth={strokeWidth} fill={color} />;
    case 'volume':
      return <Volume2 size={size} color={color} strokeWidth={strokeWidth} />;
    case 'volumeOff':
      return <VolumeX size={size} color={color} strokeWidth={strokeWidth} />;
    case 'close':
      return <X size={size} color={color} strokeWidth={strokeWidth} />;
    case 'check':
      return <Check size={size} color={color} strokeWidth={strokeWidth + 0.3} />;
    case 'checkCircle':
      return <CheckCircle2 size={size} color={color} strokeWidth={strokeWidth} />;
    case 'refresh':
      return <RefreshCw size={size} color={color} strokeWidth={strokeWidth} />;
    case 'back':
      return <ChevronLeft size={size} color={color} strokeWidth={strokeWidth} />;
    case 'chevronRight':
      return <ChevronRight size={size} color={color} strokeWidth={strokeWidth} />;
    case 'lock':
      return <Lock size={size} color={color} strokeWidth={strokeWidth} />;
    case 'notebook':
      return <NotebookPen size={size} color={color} strokeWidth={strokeWidth} />;
    case 'award':
      return <Award size={size} color={color} strokeWidth={strokeWidth} />;
    case 'flag':
      return <Flag size={size} color={color} strokeWidth={strokeWidth} />;
    case 'sliders':
      return <SlidersHorizontal size={size} color={color} strokeWidth={strokeWidth} />;
    case 'plus':
      return <Plus size={size} color={color} strokeWidth={strokeWidth} />;
    case 'gift':
      return <Gift size={size} color={color} strokeWidth={strokeWidth} />;
    case 'history':
      return <Clock size={size} color={color} strokeWidth={strokeWidth} />;
    case 'sparkles':
      return <Sparkles size={size} color={color} strokeWidth={strokeWidth} />;
    case 'camera':
      return <Camera size={size} color={color} strokeWidth={strokeWidth} />;
    case 'image':
      return <ImageIcon size={size} color={color} strokeWidth={strokeWidth} />;
    case 'send':
      return <Send size={size} color={color} strokeWidth={strokeWidth} />;
    case 'stop':
      return <Square size={size} color={color} strokeWidth={strokeWidth} fill={color} />;
    case 'thumbsUp':
      return <ThumbsUp size={size} color={color} strokeWidth={strokeWidth} />;
    case 'thumbsDown':
      return <ThumbsDown size={size} color={color} strokeWidth={strokeWidth} />;
    case 'trash':
      return <Trash2 size={size} color={color} strokeWidth={strokeWidth} />;
    case 'menu':
      return <AlignLeft size={size} color={color} strokeWidth={strokeWidth} />;
    case 'arrowDown':
      return <ArrowDown size={size} color={color} strokeWidth={strokeWidth} />;
    case 'pin':
      return <Pin size={size} color={color} strokeWidth={strokeWidth} />;
    case 'pinOff':
      return <PinOff size={size} color={color} strokeWidth={strokeWidth} />;
    case 'pencil':
      return <Pencil size={size} color={color} strokeWidth={strokeWidth} />;
    case 'copy':
      return <Copy size={size} color={color} strokeWidth={strokeWidth} />;
    case 'search':
      return <Search size={size} color={color} strokeWidth={strokeWidth} />;
    case 'info':
      return <Info size={size} color={color} strokeWidth={strokeWidth} />;
  }
}

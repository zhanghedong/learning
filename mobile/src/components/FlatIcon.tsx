import React from 'react';
import {
  Award,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  Gift,
  Moon,
  NotebookPen,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sun,
  User,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react-native';
import { colors } from '../theme/tokens';

export type FlatIconName =
  | 'sun'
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
  | 'moon'
  | 'notebook'
  | 'award'
  | 'flag'
  | 'sliders'
  | 'plus'
  | 'gift'
  | 'history';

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
  }
}

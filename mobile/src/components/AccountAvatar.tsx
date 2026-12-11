import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, StyleSheet, View } from 'react-native';
import { ApiError, request } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { useTheme } from '../theme/ThemeProvider';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';

const AVATAR_PATH = '/me/avatar';
const AVATAR_SIDE = 256;
const MAX_AVATAR_BYTES = 128 * 1024;

async function compressAvatar(uri: string): Promise<string> {
  const context = ImageManipulator.manipulate(uri, { maxWidth: AVATAR_SIDE, maxHeight: AVATAR_SIDE });
  try {
    const image = await context.renderAsync();
    try {
      const result = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.78 });
      const file = new File(result.uri);
      try {
        if (!file.size || file.size > MAX_AVATAR_BYTES) {
          throw new Error('头像压缩失败，请选择另一张图片。');
        }
        return await file.base64();
      } finally {
        try {
          file.delete();
        } catch {
          // The operating system can clear this temporary cache file later.
        }
      }
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

export function AccountAvatar({
  onOpenAccount,
  badgeBorderColor,
}: {
  onOpenAccount: () => void;
  badgeBorderColor?: string;
}) {
  const { base, session } = useAuth();
  const { theme } = useTheme();
  const token = session?.token;
  const canUpdate = Boolean(session && !session.user.mustChangePassword);
  const [avatar, setAvatar] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const load = useRef<AbortController | null>(null);
  const upload = useRef<AbortController | null>(null);

  useEffect(() => {
    setAvatar(null);
    setUpdating(false);
    const controller = new AbortController();
    load.current = controller;
    if (token) {
      void request<{ jpeg: string | null }>(base, AVATAR_PATH, undefined, token, { signal: controller.signal })
        .then(({ jpeg }) => {
          if (!controller.signal.aborted) setAvatar(jpeg);
        })
        .catch(() => {});
    }
    return () => {
      controller.abort();
      upload.current?.abort();
      upload.current = null;
    };
  }, [base, token]);

  async function chooseAvatar() {
    if (!canUpdate || !token) {
      onOpenAccount();
      return;
    }
    if (upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    setUpdating(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 1,
      });
      if (result.canceled || controller.signal.aborted) return;
      const asset = result.assets[0];
      if (!asset?.uri) throw new Error('未能读取所选图片，请重新选择。');
      const jpeg = await compressAvatar(asset.uri);
      if (controller.signal.aborted) return;
      await request(base, AVATAR_PATH, { jpeg }, token, { method: 'PUT', signal: controller.signal });
      if (controller.signal.aborted) return;
      load.current?.abort();
      setAvatar(jpeg);
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof ApiError && [404, 405].includes(error.status)
          ? '服务器暂未开放头像更新。'
          : error instanceof Error ? error.message : '请重试。';
        Alert.alert('头像更新失败', message);
      }
    } finally {
      if (upload.current === controller) {
        upload.current = null;
        setUpdating(false);
      }
    }
  }

  return (
    <TactilePressable
      accessibilityRole="button"
      accessibilityLabel={updating ? '正在更新头像' : canUpdate ? '更换头像' : '打开账号设置'}
      accessibilityState={{ busy: updating, disabled: updating }}
      disabled={updating}
      onPress={() => void chooseAvatar()}
      style={[styles.avatar, { backgroundColor: theme.subjectChineseBg }]}
    >
      {updating ? (
        <ActivityIndicator color={theme.subjectChinese} />
      ) : avatar ? (
        <Image
          source={{ uri: `data:image/jpeg;base64,${avatar}` }}
          style={styles.image}
          onError={() => setAvatar(current => current === avatar ? null : current)}
        />
      ) : (
        <FlatIcon name="user" size={23} color={theme.subjectChinese} />
      )}
      {canUpdate && !updating ? (
        <View style={[styles.editBadge, { backgroundColor: theme.subjectChinese, borderColor: badgeBorderColor ?? theme.bgSurface }]}>
          <FlatIcon name="camera" size={10} color="#FFFFFF" />
        </View>
      ) : null}
    </TactilePressable>
  );
}

const styles = StyleSheet.create({
  avatar: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  image: { width: 48, height: 48, borderRadius: 24 },
  editBadge: {
    position: 'absolute', right: -2, bottom: -2, width: 19, height: 19, borderRadius: 10,
    borderWidth: 2, alignItems: 'center', justifyContent: 'center',
  },
});

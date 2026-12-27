import { useVideoPlayer, VideoView } from 'expo-video';
import React from 'react';
import { Image, Modal, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TactilePressable } from '../../../components/TactilePressable';

export type ViewerMedia =
  | { kind: 'image'; uri: string }
  | { kind: 'video'; uri: string };

type MediaViewerModalProps = {
  media: ViewerMedia | null;
  onClose: () => void;
};

function VideoContent({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
    p.play();
  });
  return (
    <VideoView
      player={player}
      style={styles.media}
      nativeControls
      fullscreenOptions={{ enable: false }}
      allowsPictureInPicture={false}
      contentFit="contain"
    />
  );
}

export function MediaViewerModal({ media, onClose }: MediaViewerModalProps) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={media !== null} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={[styles.topBar, { paddingTop: insets.top + 10 }]}>
          <TactilePressable onPress={onClose} style={styles.closeBtn}>
            <Text style={styles.closeText}>关闭</Text>
          </TactilePressable>
        </View>
        {media?.kind === 'image' && (
          <Image source={{ uri: media.uri }} style={styles.media} resizeMode="contain" />
        )}
        {media?.kind === 'video' && <VideoContent uri={media.uri} />}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'rgba(6, 10, 9, 0.96)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 16,
    right: 16,
    zIndex: 10,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  closeBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  closeText: { color: '#FFFFFF', fontSize: 15, fontWeight: '600' },
  media: { width: '100%', height: '82%' },
});

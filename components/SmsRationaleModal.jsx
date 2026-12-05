import { Ionicons } from '@expo/vector-icons';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../context/ThemeContext';

export default function SmsRationaleModal({
  visible,
  mode = 'tracking', // 'tracking' | 'import'
  onCancel,
  onConfirm,
}) {
  const { theme, isDark } = useTheme();

  return (
    <Modal visible={visible} animationType="slide" transparent>
      <View style={[styles.overlay, { backgroundColor: theme.overlay }]}>
        <View style={[styles.sheet, { backgroundColor: theme.background }]}>
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text style={[styles.title, { color: theme.text }]}>SMS Access & Privacy</Text>
            <TouchableOpacity onPress={onCancel}>
              <Ionicons name="close-circle" size={28} color={theme.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
            <View style={[styles.heroCard, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}>
              <Ionicons name="shield-checkmark" size={28} color={theme.primary} />
              <Text style={[styles.heroTitle, { color: theme.text }]}>
                {mode === 'import'
                  ? 'Import Past Bank Transactions'
                  : 'Automatic Transaction Detection'}
              </Text>
              <Text style={[styles.heroSubtitle, { color: theme.textSecondary }]}>
                ExpenseTracker needs SMS permission to read bank transaction alerts (READ_SMS)
                {mode === 'tracking' ? ' and detect incoming alerts in real time (RECEIVE_SMS).' : '.'}
              </Text>
            </View>

            {[
              {
                icon: 'phone-portrait-outline',
                title: '100% Local On-Device Processing',
                desc: 'All SMS parsing happens offline on your device. No SMS content is ever uploaded to servers or AI APIs.',
              },
              {
                icon: 'lock-closed-outline',
                title: 'OTPs & Personal Chats Ignored',
                desc: 'OTPs, verification codes, promotional offers, failed payments, and personal conversations are skipped immediately.',
              },
              {
                icon: 'document-text-outline',
                title: 'Minimum Data Stored',
                desc: 'Raw SMS messages are never saved to your database. Only parsed transaction details and an irreversible fingerprint are kept.',
              },
              {
                icon: 'options-outline',
                title: 'You Stay in Control',
                desc: 'You can disable automatic tracking or revoke SMS permission anytime. Manual entry always continues working.',
              },
            ].map((item) => (
              <View key={item.title} style={[styles.bulletRow, { borderBottomColor: theme.borderLight }]}>
                <View style={[styles.bulletIcon, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                  <Ionicons name={item.icon} size={18} color={theme.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.bulletTitle, { color: theme.text }]}>{item.title}</Text>
                  <Text style={[styles.bulletDesc, { color: theme.textSecondary }]}>{item.desc}</Text>
                </View>
              </View>
            ))}
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: theme.border }]}>
            <TouchableOpacity
              style={[styles.cancelBtn, { borderColor: theme.border }]}
              onPress={onCancel}
            >
              <Text style={[styles.cancelText, { color: theme.textSecondary }]}>Not Now</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.confirmBtn, { backgroundColor: theme.primary }]}
              onPress={onConfirm}
            >
              <Text style={[styles.confirmText, { color: isDark ? '#000000' : '#FFFFFF' }]}>
                Continue
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 30, maxHeight: '85%' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1 },
  title: { fontSize: 18, fontWeight: '700' },
  content: { paddingHorizontal: 20, paddingTop: 16 },
  heroCard: { borderRadius: 16, borderWidth: 1, padding: 16, alignItems: 'center', marginBottom: 12 },
  heroTitle: { fontSize: 16, fontWeight: '700', marginTop: 8, textAlign: 'center' },
  heroSubtitle: { fontSize: 13, marginTop: 4, textAlign: 'center', lineHeight: 19 },
  bulletRow: { flexDirection: 'row', paddingVertical: 12, borderBottomWidth: 1, gap: 12, alignItems: 'flex-start' },
  bulletIcon: { width: 34, height: 34, borderRadius: 10, borderWidth: 1, justifyContent: 'center', alignItems: 'center', marginTop: 2 },
  bulletTitle: { fontSize: 14, fontWeight: '600' },
  bulletDesc: { fontSize: 12, marginTop: 2, lineHeight: 17 },
  footer: { flexDirection: 'row', paddingHorizontal: 20, paddingTop: 16, borderTopWidth: 1, gap: 12 },
  cancelBtn: { flex: 1, paddingVertical: 14, borderRadius: 12, alignItems: 'center', borderWidth: 1 },
  cancelText: { fontSize: 15, fontWeight: '600' },
  confirmBtn: { flex: 1, paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  confirmText: { fontSize: 15, fontWeight: '700' },
});

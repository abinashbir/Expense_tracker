import { Ionicons } from '@expo/vector-icons';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { useSettings } from '../context/SettingsContext';
import { useTheme } from '../context/ThemeContext';
import { deleteMerchantCategoryRule, getMerchantCategoryRules } from '../db/queries';
import { getSupportedBanks } from '../utils/sms/bankRegistry';

export default function SupportedBanksModal({ visible, onClose }) {
  const db = useSQLiteContext();
  const { theme, isDark } = useTheme();
  const { smsSettings, updateSmsSetting } = useSettings();
  const [merchantRules, setMerchantRules] = useState([]);

  const banks = getSupportedBanks();
  const enabledBanks = new Set(smsSettings.supportedBanks || ['SBI']);

  useEffect(() => {
    if (!visible) return;
    getMerchantCategoryRules(db).then(setMerchantRules).catch(() => {});
  }, [db, visible]);

  const toggleBank = (bankId) => {
    const next = new Set(enabledBanks);
    if (next.has(bankId)) {
      next.delete(bankId);
    } else {
      next.add(bankId);
    }
    updateSmsSetting('supportedBanks', Array.from(next));
  };

  const handleDeleteRule = async (id) => {
    await deleteMerchantCategoryRule(db, id);
    setMerchantRules((prev) => prev.filter((r) => r.id !== id));
  };

  return (
    <Modal visible={visible} animationType="slide" transparent>
      <View style={[styles.overlay, { backgroundColor: theme.overlay }]}>
        <View style={[styles.sheet, { backgroundColor: theme.background }]}>
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text style={[styles.title, { color: theme.text }]}>Supported Banks & Rules</Text>
            <TouchableOpacity onPress={onClose}>
              <Ionicons name="close-circle" size={28} color={theme.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
            <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>Active Bank Parsers</Text>

            {banks.map((bank) => {
              const isEnabled = enabledBanks.has(bank.id);
              return (
                <View
                  key={bank.id}
                  style={[styles.bankCard, { backgroundColor: theme.surface, borderColor: theme.border }]}
                >
                  <View style={styles.bankTopRow}>
                    <View style={[styles.bankIcon, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}>
                      <Ionicons name="business-outline" size={20} color={theme.primary} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.bankName, { color: theme.text }]}>{bank.name}</Text>
                      <Text style={[styles.bankCode, { color: theme.textSecondary }]}>
                        {bank.shortName} • {isEnabled ? 'Enabled' : 'Disabled'}
                      </Text>
                    </View>
                    <Switch
                      value={isEnabled}
                      onValueChange={() => toggleBank(bank.id)}
                      trackColor={{ false: theme.border, true: theme.primary }}
                      thumbColor={isEnabled ? (isDark ? '#000000' : '#FFFFFF') : theme.textTertiary}
                    />
                  </View>

                  <View style={[styles.formatsBox, { borderTopColor: theme.borderLight }]}>
                    {bank.supportedFormats.map((fmt) => (
                      <View key={fmt} style={styles.formatRow}>
                        <Ionicons name="checkmark-circle-outline" size={14} color={theme.primary} />
                        <Text style={[styles.formatText, { color: theme.textSecondary }]}>{fmt}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              );
            })}

            <View style={[styles.infoBox, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}>
              <Ionicons name="layers-outline" size={18} color={theme.textSecondary} />
              <Text style={[styles.infoText, { color: theme.textSecondary }]}>
                Built on a modular Indian bank registry. SBI is active initially, and additional banks (HDFC, ICICI, Axis, Kotak) plug in cleanly without changing transaction storage.
              </Text>
            </View>

            <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>
              Learned Merchant Categories ({merchantRules.length})
            </Text>

            {merchantRules.length === 0 ? (
              <View style={[styles.emptyRules, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <Text style={[styles.emptyRulesText, { color: theme.textSecondary }]}>
                  No saved merchant rules yet. Change a category on an auto-detected expense and enable "Remember category" to build rules automatically.
                </Text>
              </View>
            ) : (
              merchantRules.map((rule) => (
                <View
                  key={rule.id}
                  style={[styles.ruleRow, { backgroundColor: theme.surface, borderColor: theme.border }]}
                >
                  <View style={[styles.ruleIcon, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}>
                    <Ionicons name={rule.category_icon || 'pricetag-outline'} size={16} color={theme.text} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.ruleMerchant, { color: theme.text }]}>{rule.display_name}</Text>
                    <Text style={[styles.ruleCategory, { color: theme.textSecondary }]}>
                      Always → {rule.category_name}
                    </Text>
                  </View>
                  <TouchableOpacity onPress={() => handleDeleteRule(rule.id)} style={{ padding: 6 }}>
                    <Ionicons name="trash-outline" size={18} color={theme.danger} />
                  </TouchableOpacity>
                </View>
              ))
            )}
            <View style={{ height: 24 }} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 24, maxHeight: '85%' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1 },
  title: { fontSize: 18, fontWeight: '700' },
  content: { paddingHorizontal: 20, paddingTop: 16 },
  sectionTitle: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 10, marginTop: 6 },
  bankCard: { borderRadius: 16, borderWidth: 1, padding: 14, marginBottom: 12 },
  bankTopRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  bankIcon: { width: 40, height: 40, borderRadius: 12, borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
  bankName: { fontSize: 15, fontWeight: '700' },
  bankCode: { fontSize: 12, marginTop: 2 },
  formatsBox: { marginTop: 12, paddingTop: 10, borderTopWidth: 1, gap: 6 },
  formatRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  formatText: { fontSize: 12, flex: 1 },
  infoBox: { flexDirection: 'row', padding: 12, borderRadius: 12, borderWidth: 1, gap: 10, marginBottom: 16, alignItems: 'flex-start' },
  infoText: { fontSize: 12, flex: 1, lineHeight: 17 },
  emptyRules: { borderRadius: 14, borderWidth: 1, padding: 14 },
  emptyRulesText: { fontSize: 12, lineHeight: 17 },
  ruleRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 14, borderWidth: 1, padding: 12, marginBottom: 8, gap: 10 },
  ruleIcon: { width: 34, height: 34, borderRadius: 10, borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
  ruleMerchant: { fontSize: 14, fontWeight: '600' },
  ruleCategory: { fontSize: 12, marginTop: 2 },
});

import { Pressable } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';

/**
 * Eye button for a password field: lets the user read back what they typed before it is
 * checked, since the portal allows only 3 login checks per GSTIN every 15 minutes.
 */
export function ShowPasswordButton({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  const colors = useColors();
  return (
    <Pressable onPress={onToggle} hitSlop={10} accessibilityRole="button" accessibilityLabel={shown ? 'Hide password' : 'Show password'}>
      <Feather name={shown ? 'eye-off' : 'eye'} size={20} color={colors.mutedForeground} />
    </Pressable>
  );
}

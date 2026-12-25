// The switcher: arrows flip the direction, the dot flips its colors, a tap on the name opens every choice, and a
// drag moves it out of the way. Part of the tool, not of the design: the same in every project.
import { useMemo, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import { choose, chooseTheme, useChoice } from "./prototype-state";
import { flipTheme, listThemes, useTheme } from "./prototype-theme";

export interface Option {
  key: string;
  name: string;
  swatch?: readonly [ground: string, accent: string];
}

export function PrototypeBar({ variants, states, screens }: { variants: readonly Option[]; states: readonly Option[]; screens?: readonly Option[] }) {
  const { variant, state, screen, bar } = useChoice();
  const theme = useTheme();
  const [isOpen, setIsOpen] = useState(false);
  const offset = useRef(new Animated.Value(0)).current;
  const drag = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, { dy }) => Math.abs(dy) > 6,
        onPanResponderGrant: () => offset.extractOffset(),
        onPanResponderMove: (_, { dy }) => offset.setValue(dy),
        onPanResponderRelease: () => offset.flattenOffset(),
      }),
    [offset],
  );
  if (!bar) return null;

  const index = Math.max(0, variants.findIndex(({ key }) => key === variant));
  const flip = (step: number) => choose({ variant: variants[(index + step + variants.length) % variants.length]!.key });

  return (
    <Animated.View pointerEvents="box-none" style={[styles.place, { transform: [{ translateY: offset }] }]} {...drag.panHandlers}>
      {isOpen && (
        <View style={styles.panel}>
          <Choices title="Direction" options={variants} chosen={variants[index]!.key} onChoose={(key) => choose({ variant: key })} />
          {theme && <Choices title="Colors" options={listThemes(variant)} chosen={theme.key} onChoose={(key) => chooseTheme(variant, key)} />}
          {screens && <Choices title="Screen" options={screens} chosen={screen} onChoose={(key) => choose({ screen: key })} />}
          <Choices title="Data" options={states} chosen={state} onChoose={(key) => choose({ state: key })} />
        </View>
      )}
      <View style={styles.pill}>
        <Arrow name="Previous direction" glyph="‹" onPress={() => flip(-1)} />
        <Pressable accessibilityRole="button" accessibilityLabel="Prototype options" onPress={() => setIsOpen(!isOpen)} style={styles.name}>
          <Text numberOfLines={1} style={styles.nameText}>
            {variants[index]!.name}
          </Text>
        </Pressable>
        {theme && (
          <Pressable accessibilityRole="button" accessibilityLabel={`Next colors, now ${theme.name}`} onPress={flipTheme} style={styles.dot}>
            <Swatch colors={theme.swatch} size={26} />
          </Pressable>
        )}
        <Arrow name="Next direction" glyph="›" onPress={() => flip(1)} />
      </View>
    </Animated.View>
  );
}

function Arrow({ name, glyph, onPress }: { name: string; glyph: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={onPress} hitSlop={6} style={styles.arrow}>
      <Text style={styles.arrowText}>{glyph}</Text>
    </Pressable>
  );
}

/** A theme at a glance: its accent on its ground. */
function Swatch({ colors: [ground, accent], size }: { colors: readonly [string, string]; size: number }) {
  return (
    <View style={[styles.swatch, { width: size, height: size, borderRadius: size / 2, backgroundColor: ground }]}>
      <View style={{ width: size / 2, height: size / 2, borderRadius: size / 4, backgroundColor: accent }} />
    </View>
  );
}

function Choices({ title, options, chosen, onChoose }: { title: string; options: readonly Option[]; chosen: string; onChoose: (key: string) => void }) {
  return (
    <View>
      <Text style={styles.title}>{title}</Text>
      <View style={styles.choices}>
        {options.map(({ key, name, swatch }) => (
          <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: key === chosen }} onPress={() => onChoose(key)} style={[styles.choice, key === chosen && styles.chosen]}>
            {swatch && <Swatch colors={swatch} size={18} />}
            <Text style={[styles.choiceText, key === chosen && styles.chosenText]}>{name}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 0, right: 0, bottom: 38, alignItems: "center", gap: 8, zIndex: 1000 },
  pill: { flexDirection: "row", alignItems: "center", backgroundColor: "#fff", borderRadius: 22, height: 44, boxShadow: "0 6px 24px rgba(0,0,0,.45)" },
  arrow: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  arrowText: { color: "#111", fontSize: 24, lineHeight: 28 },
  dot: { width: 38, height: 44, alignItems: "center", justifyContent: "center" },
  swatch: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(0,0,0,.25)" },
  name: { height: 44, minWidth: 76, justifyContent: "center", alignItems: "center" },
  nameText: { color: "#111", fontSize: 14, fontWeight: "700" },
  panel: { width: 330, backgroundColor: "#fff", borderRadius: 20, padding: 14, gap: 12, boxShadow: "0 6px 24px rgba(0,0,0,.45)" },
  title: { color: "#777", fontSize: 12, fontWeight: "600", marginBottom: 6 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  choice: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 14, backgroundColor: "#eee" },
  chosen: { backgroundColor: "#111" },
  choiceText: { color: "#111", fontSize: 14, fontWeight: "600" },
  chosenText: { color: "#fff" },
});

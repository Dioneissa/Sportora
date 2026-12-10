import 'package:flutter/material.dart';

/// Design « Nuit de match » : fond noir bleuté, un seul accent vert citron, rouge réservé au direct.
class AppColors {
  static const bg = Color(0xFF0B0F14);
  static const surface = Color(0xFF151B23);
  static const surface2 = Color(0xFF1E2630);
  static const text = Color(0xFFF2F5F7);
  static const muted = Color(0xFF93A0AF);
  static const accent = Color(0xFFC6FF3D);
  static const onAccent = Color(0xFF0B0F14);
  static const live = Color(0xFFFF4D3D);
  static const line = Color(0xFF26303B);
}

// Polices chargées par la page web (index.html). Sur mobile, à embarquer dans les assets avant publication ;
// en attendant, la police système de repli est utilisée.
const kDisplayFont = 'Barlow Condensed';
const kBodyFont = 'Inter';

TextStyle display(double size, {Color color = AppColors.text, double spacing = 0.5}) => TextStyle(
      fontFamily: kDisplayFont,
      fontFamilyFallback: const ['Roboto'],
      fontWeight: FontWeight.w700,
      fontSize: size,
      height: 1.05,
      letterSpacing: spacing,
      color: color,
    );

/// [tv] : télévision pilotée à la télécommande → focus nettement visible.
ThemeData buildTheme({bool tv = false}) {
  const scheme = ColorScheme.dark(
    primary: AppColors.accent,
    onPrimary: AppColors.onAccent,
    secondary: AppColors.accent,
    surface: AppColors.surface,
    onSurface: AppColors.text,
    error: AppColors.live,
  );
  final base = ThemeData(useMaterial3: true, colorScheme: scheme, fontFamily: kBodyFont, fontFamilyFallback: const ['Roboto']);
  return base.copyWith(
    focusColor: AppColors.accent.withValues(alpha: tv ? 0.32 : 0.16),
    scaffoldBackgroundColor: AppColors.bg,
    appBarTheme: AppBarTheme(
      backgroundColor: AppColors.bg,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      centerTitle: false,
      titleTextStyle: display(24),
    ),
    cardTheme: CardThemeData(
      color: AppColors.surface,
      surfaceTintColor: Colors.transparent,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: const BorderSide(color: AppColors.line),
      ),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: AppColors.surface,
      selectedColor: AppColors.accent,
      side: const BorderSide(color: AppColors.line),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      labelStyle: const TextStyle(fontWeight: FontWeight.w600, color: AppColors.text),
      secondaryLabelStyle: const TextStyle(fontWeight: FontWeight.w600, color: AppColors.onAccent),
      checkmarkColor: AppColors.onAccent,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: AppColors.surface,
      surfaceTintColor: Colors.transparent,
      indicatorColor: Colors.transparent,
      height: 68,
      iconTheme: WidgetStateProperty.resolveWith((s) =>
          IconThemeData(color: s.contains(WidgetState.selected) ? AppColors.accent : AppColors.muted)),
      labelTextStyle: WidgetStateProperty.resolveWith((s) => TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w600,
          color: s.contains(WidgetState.selected) ? AppColors.accent : AppColors.muted)),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: AppColors.accent,
        foregroundColor: AppColors.onAccent,
        minimumSize: const Size(48, 48),
        textStyle: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: AppColors.text,
        minimumSize: const Size(48, 48),
        side: const BorderSide(color: Color(0xFF3A4756), width: 1.5),
        textStyle: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    ),
    dividerColor: AppColors.line,
  );
}

/// Logo : SPORT en blanc, ORA en vert citron, police condensée espacée.
class Wordmark extends StatelessWidget {
  final double size;
  const Wordmark({super.key, this.size = 26});
  @override
  Widget build(BuildContext context) => RichText(
        text: TextSpan(style: display(size, spacing: 3), children: const [
          TextSpan(text: 'SPORT'),
          TextSpan(text: 'ORA', style: TextStyle(color: AppColors.accent)),
        ]),
      );
}

/// Pastille d'équipe : logo réseau si disponible, sinon initiales.
class Crest extends StatelessWidget {
  final String name;
  final String? logoUrl;
  final double size;
  const Crest({super.key, required this.name, this.logoUrl, this.size = 40});

  String get _initials {
    final parts = name.trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
    if (parts.isEmpty) return '?';
    if (parts.length == 1) return parts.first.substring(0, parts.first.length.clamp(1, 3)).toUpperCase();
    return (parts.first[0] + parts[1][0]).toUpperCase();
  }

  @override
  Widget build(BuildContext context) {
    final fallback = Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: const BoxDecoration(shape: BoxShape.circle, color: AppColors.surface2),
      child: Text(_initials, style: TextStyle(fontSize: size * 0.32, fontWeight: FontWeight.w700, color: AppColors.text)),
    );
    if (logoUrl == null || logoUrl!.isEmpty) return fallback;
    return ClipOval(
      child: Image.network(logoUrl!, width: size, height: size, fit: BoxFit.contain,
          errorBuilder: (_, _, _) => fallback, loadingBuilder: (_, child, p) => p == null ? child : fallback),
    );
  }
}

/// Pastille rouge « EN DIRECT » avec point blanc ; [detail] = minute ou période.
class LiveBadge extends StatelessWidget {
  final String? detail;
  const LiveBadge({super.key, this.detail});
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(color: AppColors.live, borderRadius: BorderRadius.circular(99)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 6, height: 6, decoration: const BoxDecoration(shape: BoxShape.circle, color: Colors.white)),
          const SizedBox(width: 5),
          const Text('EN DIRECT', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.4, color: Colors.white)),
          if (detail != null) Text(' · $detail', style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: Colors.white)),
        ]),
      );
}

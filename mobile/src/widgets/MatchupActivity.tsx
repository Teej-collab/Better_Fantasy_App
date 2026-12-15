import { Button, Gauge, HStack, Image, ProgressView, Spacer, Text, VStack, ZStack } from '@expo/ui/swift-ui';
import {
  activityBackgroundTint,
  aspectRatio,
  background,
  buttonStyle,
  clipShape,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  gaugeStyle,
  layoutPriority,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  padding,
  resizable,
  tint,
  widgetURL,
} from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';

// Your matchup on the Lock Screen and in the Dynamic Island on game day
// (2026-10), with both teams' logos like ESPN's. The backend keeps it
// current with pushes while the phone is locked
// (backend/app/domain/live_activity.py builds these same props — change
// the two together). A touchdown by one of your starters arrives as
// moment 'td' with an alert, which pops the Dynamic Island open on the
// TOUCHDOWN view for a few seconds. Only import this file through
// lib/liveActivity.ts: it needs the ExpoWidgets native module.
export type MatchupActivityProps = {
  state: 'pre' | 'live' | 'between' | 'final';
  week: number | null;
  // A playoff game spanning weeks (2026-12-15): "Semifinal · Wk 1 of 2".
  // The scores are then the combined score, the projections the game's,
  // and the odds the chance to advance; *WeekScore is this week's alone
  // once earlier weeks are in the total.
  round?: string | null;
  myWeekScore?: number | null;
  oppWeekScore?: number | null;
  // The league's name for the header: one Live Activity per league.
  leagueName?: string | null;
  myName: string;
  oppName: string;
  myScore: number;
  oppScore: number;
  myProjected: number;
  oppProjected: number;
  myLeft: number;
  oppLeft: number;
  // 0–100, or null before there's an estimate.
  winProbability: number | null;
  matchupId: number;
  updatedAt: number;
  // Logos: saved on the phone as <logoDir>logo-<team id> (lib/widgetAssets.ts).
  myTeamId?: number | null;
  oppTeamId?: number | null;
  myInitials?: string;
  oppInitials?: string;
  logoDir?: string | null;
  // "Puka Nacua TD +8.8" — your latest touchdown, for a couple of hours.
  lastPlay?: string | null;
  // 'td' for ~45 seconds after it, while the alert shows.
  moment?: 'td' | null;
  // One page per league (2026-12-15): `pages` holds each league's
  // matchup and `page` the one showing. The Next button turns `page`
  // natively (expo-widgets patch, LiveActivityPager) — only `page`
  // changes, so the layout draws pages[page], not the top level.
  leagueId?: number | null;
  page?: number | null;
  pages?: Partial<MatchupActivityProps>[] | null;
};

const MatchupActivity = (raw: MatchupActivityProps, environment: LiveActivityEnvironment) => {
  'widget';
  // Everything has to be declared inside this function: the bundler only
  // keeps its body.
  // The page showing. The latest touchdown belongs to the page the
  // backend sent it with, so it's hidden on the others.
  const pageCount = raw.pages ? raw.pages.length : 0;
  const pageIndex = raw.page != null && raw.pages && raw.page < raw.pages.length ? raw.page : 0;
  const shown = pageCount > 1 && raw.pages ? raw.pages[pageIndex] : null;
  const samePage = !shown || shown.leagueId === raw.leagueId;
  const props: MatchupActivityProps = shown
    ? { ...raw, ...shown, lastPlay: samePage ? raw.lastPlay : null, moment: samePage ? raw.moment : null }
    : raw;
  const text = '#eceef1';
  const muted = '#8790a0';
  const accent = environment.isLuminanceReduced ? '#b8ffa8' : '#39ff14';
  const live = '#ef4444';
  const loss = '#f87171';
  const url = `weekendleague://matchup/${props.matchupId}`;

  const fmt = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
  const pre = props.state === 'pre';
  const final = props.state === 'final';
  const myValue = pre ? props.myProjected : props.myScore;
  const oppValue = pre ? props.oppProjected : props.oppScore;
  const myWinning = myValue >= oppValue;
  const margin = Math.round((myValue - oppValue) * 10) / 10;
  const marginText = `${margin >= 0 ? '+' : ''}${margin.toFixed(1)}`;
  const td = props.moment === 'td';
  // Live projections under each score once games are underway — the same
  // live projected totals as the app's Your Week card (before kickoff the
  // big number already is the projection).
  const showProj = !pre && !final;

  const label = props.state === 'live' ? '● LIVE' : final ? 'FINAL' : pre ? 'KICKOFF SOON' : 'BETWEEN GAMES';
  const labelColor = props.state === 'live' ? live : accent;
  const odds = props.winProbability !== null ? `${props.winProbability}% to ${props.round ? 'advance' : 'win'}` : '';
  const left = final ? '' : `You ${props.myLeft} left · Them ${props.oppLeft} left`;
  const weekScore =
    props.myWeekScore != null && props.oppWeekScore != null ? `This wk ${fmt(props.myWeekScore)}–${fmt(props.oppWeekScore)}` : '';
  const footer = environment.isStale ? 'Updating…' : [odds, weekScore || left].filter((s) => s.length > 0).join('  ·  ');
  const league = (props.leagueName || 'The Weekend').toUpperCase();
  const heading = props.round ? `${props.round} · ${league}`.toUpperCase() : props.week ? `WEEK ${props.week} · ${league}` : league;

  // A team's logo, or its initials until the logo is saved on the phone.
  const logo = (teamId: number | null | undefined, initials: string | undefined, size: number, ring: string) => (
    <ZStack modifiers={[frame({ width: size, height: size })]}>
      <Text
        modifiers={[
          font({ size: Math.round(size * 0.38), weight: 'heavy' }),
          foregroundStyle(text),
          frame({ width: size, height: size }),
          background(ring),
          clipShape('circle'),
        ]}>
        {initials ?? '?'}
      </Text>
      {props.logoDir && teamId ? (
        <Image
          uiImage={`${props.logoDir}logo-${teamId}`}
          modifiers={[resizable(), aspectRatio({ contentMode: 'fill' }), frame({ width: size, height: size }), clipShape('circle')]}
        />
      ) : null}
    </ZStack>
  );
  const myLogo = (size: number) => logo(props.myTeamId, props.myInitials, size, '#13301a');
  const oppLogo = (size: number) => logo(props.oppTeamId, props.oppInitials, size, '#2a1a12');
  // A score is never cut short: it keeps its full width, and the team name
  // under it shrinks or truncates instead. Niko's "114.6" showed as "11…"
  // next to a long team name (2026-10-11).
  const score = (value: number, color: string, size: number) => (
    <Text
      modifiers={[
        font({ size, weight: 'heavy', design: 'rounded' }),
        monospacedDigit(),
        foregroundStyle(color),
        lineLimit(1),
        fixedSize({ horizontal: true, vertical: false }),
        layoutPriority(2),
      ]}>
      {fmt(value)}
    </Text>
  );
  // Next league: turns the page on the phone itself (no app needed).
  const nextButton =
    pageCount > 1 ? (
      <Button target="page:next" modifiers={[buttonStyle('plain')]}>
        <Text
          modifiers={[
            font({ size: 11, weight: 'heavy' }),
            monospacedDigit(),
            foregroundStyle(accent),
            padding({ horizontal: 8, vertical: 3 }),
            background('#1d3a17'),
            clipShape('capsule'),
            lineLimit(1),
            fixedSize({ horizontal: true, vertical: false }),
          ]}>
          {`${pageIndex + 1}/${pageCount} ›`}
        </Text>
      </Button>
    ) : null;
  const oddsBar =
    props.winProbability !== null && !final ? (
      <ProgressView value={props.winProbability / 100} modifiers={[tint(myWinning ? accent : loss)]} />
    ) : null;
  const lastPlayRow = props.lastPlay ? (
    <HStack spacing={6}>
      <Text modifiers={[font({ size: 11, weight: 'heavy' }), foregroundStyle(accent)]}>⚡︎</Text>
      <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(text), lineLimit(1)]}>{props.lastPlay}</Text>
      <Spacer />
    </HStack>
  ) : null;
  const touchdown = (
    <VStack alignment="leading" spacing={6}>
      <HStack spacing={10}>
        {myLogo(34)}
        <Text modifiers={[font({ size: 28, weight: 'black' }), foregroundStyle(accent)]}>TOUCHDOWN</Text>
        <Spacer />
      </HStack>
      <Text modifiers={[font({ size: 15, weight: 'semibold' }), foregroundStyle(text), lineLimit(1)]}>{props.lastPlay ?? ''}</Text>
      <Text modifiers={[font({ size: 12, weight: 'semibold' }), foregroundStyle(muted), lineLimit(1)]}>
        {`${props.myName} ${fmt(props.myScore)} – ${fmt(props.oppScore)} ${props.oppName}`}
      </Text>
    </VStack>
  );

  const side = (mine: boolean, size: number) => (
    <HStack spacing={8}>
      {mine ? myLogo(size) : null}
      <VStack alignment={mine ? 'leading' : 'trailing'} spacing={1}>
        {score(mine ? myValue : oppValue, mine ? (myWinning && !pre ? accent : text) : !myWinning && !pre ? loss : text, size === 32 ? 27 : 26)}
        <Text modifiers={[font({ size: 11, weight: 'semibold' }), foregroundStyle(muted), lineLimit(1), minimumScaleFactor(0.7)]}>
          {mine ? props.myName : props.oppName}
        </Text>
        {showProj ? (
          <Text modifiers={[font({ size: 10, weight: 'semibold' }), monospacedDigit(), foregroundStyle(muted)]}>
            {`Proj ${fmt(mine ? props.myProjected : props.oppProjected)}`}
          </Text>
        ) : null}
      </VStack>
      {!mine ? oppLogo(size) : null}
    </HStack>
  );

  return {
    banner: (
      <VStack alignment="leading" spacing={10} modifiers={[padding({ all: 16 }), activityBackgroundTint('#0d1016'), widgetURL(url)]}>
        {td ? (
          touchdown
        ) : (
          <VStack alignment="leading" spacing={10}>
            <HStack>
              <Text modifiers={[font({ size: 11, weight: 'heavy' }), foregroundStyle(labelColor)]}>{label}</Text>
              <Spacer />
              <Text modifiers={[font({ size: 11, weight: 'heavy' }), foregroundStyle(muted), lineLimit(1), minimumScaleFactor(0.7)]}>{heading}</Text>
              {nextButton}
            </HStack>
            <HStack spacing={6}>
              {side(true, 32)}
              <Spacer />
              <Text
                modifiers={[
                  font({ size: 12, weight: 'bold', design: 'rounded' }),
                  foregroundStyle(myWinning ? accent : loss),
                  padding({ horizontal: 7, vertical: 3 }),
                  background(myWinning ? '#1d3a17' : '#3a1717'),
                  clipShape('capsule'),
                  lineLimit(1),
                  fixedSize({ horizontal: true, vertical: false }),
                  layoutPriority(1),
                ]}>
                {pre ? 'PROJ' : marginText}
              </Text>
              <Spacer />
              {side(false, 32)}
            </HStack>
            {oddsBar}
            <Text modifiers={[font({ size: 11 }), foregroundStyle(muted), lineLimit(1)]}>{pre ? 'Projected' : footer}</Text>
            {lastPlayRow}
          </VStack>
        )}
      </VStack>
    ),
    // Compact: your logo and score on the left, theirs on the right.
    compactLeading: (
      <HStack spacing={5}>
        {myLogo(20)}
        {score(myValue, myWinning ? accent : text, 14)}
      </HStack>
    ),
    compactTrailing: (
      <HStack spacing={5}>
        {score(oppValue, myWinning ? text : loss, 14)}
        {oppLogo(20)}
      </HStack>
    ),
    // Minimal (another app shares the Island): your logo in a win-% ring.
    minimal: (
      <ZStack>
        <Gauge value={(props.winProbability ?? 50) / 100} modifiers={[gaugeStyle('circularCapacity'), tint(myWinning ? accent : loss)]} />
        {myLogo(14)}
      </ZStack>
    ),
    expandedLeading: td ? (
      myLogo(40)
    ) : (
      <VStack alignment="leading" modifiers={[padding({ leading: 4 })]}>
        {side(true, 40)}
      </VStack>
    ),
    expandedTrailing: td ? (
      <Text modifiers={[font({ size: 22, weight: 'heavy', design: 'rounded' }), foregroundStyle(accent)]}>{marginText}</Text>
    ) : (
      <VStack alignment="trailing" modifiers={[padding({ trailing: 4 })]}>
        {side(false, 40)}
      </VStack>
    ),
    expandedCenter: td ? (
      <Text modifiers={[font({ size: 20, weight: 'black' }), foregroundStyle(accent)]}>TOUCHDOWN</Text>
    ) : (
      <Text modifiers={[font({ size: 11, weight: 'heavy' }), foregroundStyle(labelColor)]}>{label}</Text>
    ),
    expandedBottom: (
      <VStack spacing={6} modifiers={[padding({ horizontal: 4 }), widgetURL(url)]}>
        {td ? (
          <Text modifiers={[font({ size: 14, weight: 'semibold' }), foregroundStyle(text), lineLimit(1)]}>{props.lastPlay ?? ''}</Text>
        ) : (
          oddsBar
        )}
        <Text modifiers={[font({ size: 12 }), foregroundStyle(muted), lineLimit(1)]}>
          {td ? `${props.myName} ${fmt(props.myScore)} – ${fmt(props.oppScore)}` : pre ? 'Projected' : footer}
        </Text>
        {!td ? lastPlayRow : null}
        {!td ? nextButton : null}
      </VStack>
    ),
  };
};

export default createLiveActivity<MatchupActivityProps>('MatchupActivity', MatchupActivity);

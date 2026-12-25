import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'tests/transitEngine.test.ts',
      'tests/eta.test.ts',
      'tests/arrivalNotifications.test.ts',
      'tests/speedTelemetryAnomalies.test.ts',
      'tests/commuteAndAlarm.test.ts',
      'tests/commuterFlow.test.ts',
      'tests/indexedDbCache.test.ts',
      'tests/stopSearchAndAlternatives.test.ts',
      'tests/sseDelta.test.ts',
      'tests/routeCompare.test.ts',
      'tests/pinnedStops.test.ts',
      'tests/rushHourPrediction.test.ts',
      'tests/commuteBriefing.test.ts',
    ],
    restoreMocks: true,
    clearMocks: true,
  },
});

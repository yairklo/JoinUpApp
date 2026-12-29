const express = require('express');
const { authenticateToken, attachOptionalUser } = require('../utils/auth');
const {
  notificationService,
  mapGameForClient,
  createGame,
  searchGames,
  convertGameToSeries,
  patchGame,
  updateGame,
  deleteGame,
  cancelGame,
  getPublicGames,
  getMyGames,
  getMyHistory,
  getFriendsGames,
  getCityGames,
  getAllGames,
  getGamesByField,
  getGamesByDate,
  getTodayCityGames,
  getGameById,
  getGameRatings,
  loadGameForImageEdit,
} = require('../services/gameService');
const {
  getGameResult,
  upsertGameResult,
  deleteGameResult,
  disputeGameResult,
} = require('../services/gameResultService');
const { createRateLimiter } = require('../middleware/rateLimit');
const gameRosterRouter = require('./gameRoster');
const gameTeamsRouter = require('./gameTeams');
const gameRolesRouter = require('./gameRoles');
const gamePickSessionRouter = require('./gamePickSession');

const { prisma } = require('../lib/prisma');
const { createImageUpload, handleSingleUpload, absoluteUrlFor, deleteUploadedFile } = require('../middleware/upload');

const gameImageUpload = createImageUpload('games');

const router = express.Router();

const resultDisputeLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10, prefix: 'result-dispute' });

// Every public game is announced to its city, so creation gets its own ceiling.
const createGameLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 30,
  prefix: 'game-create',
  resolveUserId: async (req) => req.user?.id || null,
});

function handleRouteError(res, error, fallbackMessage) {
  console.error(fallbackMessage, error);
  const status = error.status || 500;
  return res.status(status).json({
    error: error.status ? (error.message || fallbackMessage) : fallbackMessage,
    ...(error.details ? { details: error.details } : {}),
    ...(error.status && error.code ? { code: error.code } : {}),
  });
}

router.get('/public', async (req, res) => {
  try {
    res.json(await getPublicGames(req.query, req.user?.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to get public games');
  }
});

router.get('/my', authenticateToken, async (req, res) => {
  try {
    res.json(await getMyGames(req.user.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to fetch my games');
  }
});

router.get('/my/history', authenticateToken, async (req, res) => {
  try {
    res.json(await getMyHistory(req.user.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to fetch history');
  }
});

router.get('/friends', authenticateToken, async (req, res) => {
  try {
    res.json(await getFriendsGames(req.user.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to find games with friends');
  }
});

router.get('/city', attachOptionalUser, async (req, res) => {
  try {
    res.json(await getCityGames(req.query.city, req.user?.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to get games by city');
  }
});

// Match result + per-player stats (see services/gameResultService.js). Declared ahead of the
// '/:id' catch-alls; GET honours friends-only access, writes need MANAGER+ or admin.
router.get('/:id/result', authenticateToken, async (req, res) => {
  try {
    res.json(await getGameResult(req.params.id, req.user.id, { isAdmin: !!req.user?.isAdmin }));
  } catch (error) {
    handleRouteError(res, error, 'Failed to load game result');
  }
});

router.put('/:id/result', authenticateToken, async (req, res) => {
  try {
    res.json(await upsertGameResult(req.params.id, req.user.id, req.body, { isAdmin: !!req.user?.isAdmin }));
  } catch (error) {
    handleRouteError(res, error, 'Failed to save game result');
  }
});

router.delete('/:id/result', authenticateToken, async (req, res) => {
  try {
    res.json(await deleteGameResult(req.params.id, req.user.id, { isAdmin: !!req.user?.isAdmin }));
  } catch (error) {
    handleRouteError(res, error, 'Failed to delete game result');
  }
});

router.post('/:id/result/dispute', authenticateToken, resultDisputeLimiter, async (req, res) => {
  try {
    res.status(201).json(await disputeGameResult(req.params.id, req.user.id, req.body || {}));
  } catch (error) {
    handleRouteError(res, error, 'Failed to dispute game result');
  }
});

router.post('/:id/recurrence', authenticateToken, async (req, res) => {
  try {
    const { copyParticipants } = req.body || {};
    const isAdmin = !!req.user?.isAdmin;
    const result = await convertGameToSeries(
      req.params.id,
      copyParticipants,
      req.user.id,
      isAdmin,
      req.io
    );
    return res.json(result);
  } catch (error) {
    return handleRouteError(res, error, 'Failed to convert game to series');
  }
});

router.patch('/:id', authenticateToken, async (req, res) => {
  try {
    res.json(await patchGame(req.params.id, req.body, req.user.id, req.io));
  } catch (error) {
    handleRouteError(res, error, 'Failed to update game');
  }
});

// Query parameters that narrow the list. Without any of them this is the plain "all active games"
// feed; with one, the request is served by the same search that backs /api/games/search so the
// filter is honoured instead of silently ignored.
const LIST_FILTER_KEYS = ['sport', 'city', 'q', 'fieldId', 'date', 'isOpenToJoin', 'networkGames'];

router.get('/', attachOptionalUser, async (req, res) => {
  try {
    const hasFilter = LIST_FILTER_KEYS.some((k) => typeof req.query[k] !== 'undefined' && req.query[k] !== '');
    res.json(hasFilter ? await searchGames(req.query, req.user?.id, { dedupe: false }) : await getAllGames(req.user?.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to get games');
  }
});

router.get('/search', attachOptionalUser, async (req, res) => {
  try {
    res.json(await searchGames(req.query, req.user?.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to search games');
  }
});

router.get('/field/:fieldId', attachOptionalUser, async (req, res) => {
  try {
    res.json(await getGamesByField(req.params.fieldId, req.user?.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to get games by field');
  }
});

router.get('/date/:date', attachOptionalUser, async (req, res) => {
  try {
    res.json(await getGamesByDate(req.params.date, req.user?.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to get games by date');
  }
});

router.get('/today-city', attachOptionalUser, async (req, res) => {
  try {
    res.json(await getTodayCityGames(req.query.city, req.user?.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to get games');
  }
});

router.post('/', authenticateToken, createGameLimiter, async (req, res) => {
  try {
    const game = await createGame(req.body, req.user, req.io);
    return res.status(201).json(mapGameForClient(game, req.user.id));
  } catch (error) {
    return handleRouteError(res, error, 'Failed to create game');
  }
});

router.get('/:id/ratings', authenticateToken, async (req, res) => {
  try {
    res.json(await getGameRatings(req.params.id, req.user.id));
  } catch (error) {
    handleRouteError(res, error, 'Failed to load game ratings');
  }
});

// Public games are viewable signed-out (shared links); getGameById returns a sanitized guest
// view, and a friends-only game asks a guest to sign in (401 SIGN_IN_REQUIRED).
router.get('/:id', attachOptionalUser, async (req, res) => {
  try {
    res.json(await getGameById(req.params.id, req.user?.id, { isAdmin: !!req.user?.isAdmin }));
  } catch (error) {
    handleRouteError(res, error, 'Failed to get game');
  }
});

router.put('/:id', authenticateToken, async (req, res) => {
  try {
    res.json(await updateGame(req.params.id, req.body, req.user.id, req.io));
  } catch (error) {
    handleRouteError(res, error, 'Failed to update game');
  }
});

router.post('/:id/cancel', authenticateToken, async (req, res) => {
  try {
    res.json(await cancelGame(req.params.id, req.user.id, !!req.user?.isAdmin, req.io));
  } catch (error) {
    handleRouteError(res, error, 'Failed to cancel game');
  }
});

// Upload / remove a game's own cover photo (organizer, MANAGER+ role or admin). Cards prefer this
// over the series image and the field photo.
router.post('/:id/image', authenticateToken, handleSingleUpload(gameImageUpload, 'image'), async (req, res) => {
  try {
    const game = await loadGameForImageEdit(req.params.id, req.user.id, !!req.user?.isAdmin, { forUpload: true });
    if (!req.file) return res.status(400).json({ error: 'No image file provided' });
    const imageUrl = absoluteUrlFor(req, 'games', req.file.filename);
    await prisma.game.update({ where: { id: game.id }, data: { imageUrl } });
    if (game.imageUrl) deleteUploadedFile(game.imageUrl);
    res.json({ imageUrl });
  } catch (error) {
    handleRouteError(res, error, 'Failed to upload game image');
  }
});

router.delete('/:id/image', authenticateToken, async (req, res) => {
  try {
    const game = await loadGameForImageEdit(req.params.id, req.user.id, !!req.user?.isAdmin);
    await prisma.game.update({ where: { id: game.id }, data: { imageUrl: null } });
    if (game.imageUrl) deleteUploadedFile(game.imageUrl);
    res.json({ imageUrl: null });
  } catch (error) {
    handleRouteError(res, error, 'Failed to remove game image');
  }
});

router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    res.json(await deleteGame(req.params.id, req.user.id, !!req.user?.isAdmin, req.io));
  } catch (error) {
    handleRouteError(res, error, 'Failed to delete game');
  }
});

// Sub-domain routers (roster / teams / roles / pick session)
router.use(gameRosterRouter);
router.use(gameTeamsRouter);
router.use(gameRolesRouter);
router.use(gamePickSessionRouter);

module.exports = router;

const router = require('express').Router();
const { authenticateToken } = require('../utils/auth');
const actions = require('../services/rosterActions');
router.post('/:op', authenticateToken, async (req, res) => {
  try {
    res
      .set('Cache-Control', 'no-store')
      .json(await actions.invoke(req.params.op, req.body, req.user, req.io));
  } catch (e) {
    const body = actions.error(e);
    res
      .status(
        {
          UNAUTHORIZED: 401,
          FORBIDDEN: 403,
          AGE_GATE_REQUIRED: 403,
          ACCOUNT_DELETED: 403,
          NOT_FOUND: 404,
          OPERATION_FAILED: 500,
          INVALID_INPUT: 400,
        }[body.code] || 409,
      )
      .json(body);
  }
});
module.exports = router;

// Properties
import Properties from "../properties";

// Database
import AccountModel from "../models/AccountModel";
import UserModel from "../models/UserModel";

// Security
import { authorize, authorizeFeature } from "../security/SecurityManager";
const { FEATURE_ROLES } = require("../services/featureRoles.cjs");

// Errors
import Errors from "../classes/Errors";
import ErrorManager from "../classes/ErrorManager";

async function accountIdsFor(user) {
    const id = user?.id ?? user?._id;
    const current = typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id) ? await UserModel.get(id) : null;
    const ids = current?.accountId ?? current?._doc?.accountId;
    return (current?.active ?? current?._doc?.active) === false || !Array.isArray(ids) ? [] : ids.map(String);
}

const AccountController = {


   init: router => {
     const baseUrl = `${Properties.API}/account`;
     router.get(baseUrl + "/all", authorize([]), AccountController.getAccounts);
     router.post(baseUrl + "/updateMarkUp", authorize(["ADMIN"]), authorizeFeature(FEATURE_ROLES.settings), AccountController.updateMarkUp);
   },

    getAccounts: async (req, res) => {
        try {
            const permitted = await accountIdsFor(req.user);
            const requested = req.query["accountIdArray[]"];
            const ids = Array.isArray(requested) ? permitted.filter(id => requested.includes(id))
                : typeof requested === 'string' ? permitted.filter(id => id === requested) : permitted;
            res.json(ids.length ? await AccountModel.getUserAccount(ids) : []);
        } catch (err) {
            const safeErr = ErrorManager.getSafeError(err);
            res.status(safeErr.status).json(safeErr);
        }
    },

    updateMarkUp: async (req, res) => {
        try {
            const { accountId, markup } = req.body;
            const permitted = await accountIdsFor(req.user);
            if (!permitted.includes(accountId)) {
                return res.status(403).json({ error: "That account is unavailable." });
            }
            const result = await AccountModel.updateMarkUp({ id: accountId, markUp: parseFloat(markup) });
            res.json(result);
        } catch (err) {
            const safeErr = ErrorManager.getSafeError(err);
            res.status(safeErr.status).json(safeErr);
        }
    },

};

export default {
    ...AccountController,
};

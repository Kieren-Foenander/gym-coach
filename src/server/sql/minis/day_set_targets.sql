-- Only if no one has changed them since: the targets are compared as they were read.
UPDATE mini_days SET targets = :targets WHERE user_id = :userId AND day = :day AND targets = :readTargets

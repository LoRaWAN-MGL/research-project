UPDATE ttn.receptions
SET forwarder_gateway_id = CASE
        WHEN gateway_id = 'packetbroker' THEN rx_json->'packet_broker'->>'forwarder_gateway_id'
        ELSE gateway_id
    END;
